package downloader

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"sync"
	"time"

	"bilibili_downloader/pkg/bilibili"

	"github.com/Eyevinn/mp4ff/mp4"
)

const maxPreviewRange = 128 * 1024 * 1024

// PreviewReader 供边读边播：有些视频的地址要校验来源，课堂视频还需要播放授权，界面无法直接读取，
// 由这里按需读取一段，在内存中处理后交给播放器。不写入文件；播放授权只保留在当前预览期间，也不会传给界面。
type PreviewReader struct {
	mu      sync.Mutex
	current *previewSession
	serial  int
	ticket  int // 最近一次打开的预览，较早的请求晚到时不能覆盖它
	client  *http.Client
}

type previewSession struct {
	keys   map[string][]byte
	tracks map[string]*previewSource
}

type previewSource struct {
	mu   sync.Mutex
	urls []string
	drm  bool
	info *mp4.DecryptInfo
}

// PreviewHead 是一路画面或声音的开头：初始化数据和分段索引。
type PreviewHead struct {
	Init  string `json:"init"`
	Index string `json:"index"`
}

func NewPreviewReader() *PreviewReader {
	return &PreviewReader{client: &http.Client{Transport: mediaTransport, Timeout: 30 * time.Second}}
}

// Begin 在获取地址之前调用，并丢弃上一个预览的内容。
func (p *PreviewReader) Begin() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.current = nil
	p.ticket++
	return p.ticket
}

// Open 把需要由后端读取的各路流换成只在本次预览有效的编号；课堂视频同时申请一次播放授权。
func (p *PreviewReader) Open(ctx context.Context, client *bilibili.Client, ticket int, info *bilibili.PreviewInfo) error {
	var tracks []*bilibili.PreviewTrack
	for i := range info.Qualities {
		for j := range info.Qualities[i].Video {
			tracks = append(tracks, &info.Qualities[i].Video[j])
		}
	}
	for i := range info.Audio {
		tracks = append(tracks, &info.Audio[i])
	}
	var relayed, protected []*bilibili.PreviewTrack
	for _, track := range tracks {
		if track.DRMURI != "" {
			protected = append(protected, track)
		}
		if track.DRMURI != "" || track.Relay {
			relayed = append(relayed, track)
		}
	}
	if len(relayed) == 0 {
		return nil
	}
	var keys map[string][]byte
	if len(protected) > 0 {
		var err error
		if keys, err = client.ResolvePreviewKeys(ctx, protected); err != nil {
			return err
		}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if ticket != p.ticket {
		return fmt.Errorf("预览已关闭，请重新打开")
	}
	p.current = &previewSession{keys: keys, tracks: make(map[string]*previewSource)}
	for _, track := range relayed {
		p.serial++
		track.Source = strconv.Itoa(p.serial)
		p.current.tracks[track.Source] = &previewSource{urls: track.URLs, drm: track.DRMURI != ""}
		track.URLs = []string{}
	}
	return nil
}

func (p *PreviewReader) Close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.current = nil
	p.ticket++
}

func (p *PreviewReader) track(id string) (*previewSource, map[string][]byte, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.current == nil || p.current.tracks[id] == nil {
		return nil, nil, fmt.Errorf("预览已关闭，请重新打开")
	}
	return p.current.tracks[id], p.current.keys, nil
}

// Head 读取开头部分；indexStart 之前是初始化数据，之后到 indexEnd 是分段索引。
func (p *PreviewReader) Head(ctx context.Context, id string, indexStart, indexEnd int64) (*PreviewHead, error) {
	track, keys, err := p.track(id)
	if err != nil {
		return nil, err
	}
	if indexStart <= 0 || indexEnd <= indexStart || indexEnd > 8*1024*1024 {
		return nil, fmt.Errorf("视频索引无效")
	}
	data, err := p.read(ctx, track, 0, indexEnd)
	if err != nil {
		return nil, err
	}
	clear := data[:indexStart]
	if track.drm {
		var info *mp4.DecryptInfo
		if clear, info, err = clearCourseInit(clear, keys); err != nil {
			return nil, err
		}
		track.mu.Lock()
		track.info = info
		track.mu.Unlock()
	}
	return &PreviewHead{Init: base64.StdEncoding.EncodeToString(clear), Index: base64.StdEncoding.EncodeToString(data[indexStart:])}, nil
}

// Segment 读取并处理一段，返回 base64 数据。
func (p *PreviewReader) Segment(ctx context.Context, id string, from, to int64) (string, error) {
	track, keys, err := p.track(id)
	if err != nil {
		return "", err
	}
	track.mu.Lock()
	info := track.info
	track.mu.Unlock()
	if track.drm && info == nil || from <= 0 || to <= from || to-from >= maxPreviewRange {
		return "", fmt.Errorf("视频分段无效")
	}
	data, err := p.read(ctx, track, from, to)
	if err != nil {
		return "", err
	}
	if track.drm {
		if data, err = clearCourseSegment(data, *info, keys); err != nil {
			return "", err
		}
	}
	return base64.StdEncoding.EncodeToString(data), nil
}

func (p *PreviewReader) read(ctx context.Context, track *previewSource, from, to int64) ([]byte, error) {
	var last error
	for i, address := range track.urls {
		// 还有备用地址时不久等
		wait := 30 * time.Second
		if i < len(track.urls)-1 {
			wait = 10 * time.Second
		}
		attempt, cancel := context.WithTimeout(ctx, wait)
		data, err := p.readFrom(attempt, address, from, to)
		cancel()
		if err == nil {
			return data, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		last = err
	}
	if last == nil {
		last = fmt.Errorf("视频没有可用地址")
	}
	return nil, last
}

func (p *PreviewReader) readFrom(ctx context.Context, address string, from, to int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, fmt.Errorf("视频地址无效")
	}
	setMediaHeaders(req)
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", from, to))
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("视频读取失败，请检查网络后重试")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent {
		return nil, fmt.Errorf("视频读取失败（%d）", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, to-from+2))
	if err != nil || int64(len(data)) != to-from+1 {
		return nil, fmt.Errorf("视频数据不完整")
	}
	return data, nil
}

func decodeCourseBoxes(data []byte) (boxes []mp4.Box, err error) {
	defer func() {
		if recover() != nil {
			boxes, err = nil, fmt.Errorf("课堂媒体格式无效")
		}
	}()
	reader := bytes.NewReader(data)
	for position := uint64(0); position < uint64(len(data)); {
		box, err := mp4.DecodeBox(position, reader)
		if err != nil || box.Size() == 0 {
			return nil, fmt.Errorf("课堂媒体格式无效")
		}
		boxes = append(boxes, box)
		position = uint64(len(data) - reader.Len())
	}
	return boxes, nil
}

func clearCourseInit(data []byte, keys map[string][]byte) ([]byte, *mp4.DecryptInfo, error) {
	boxes, err := decodeCourseBoxes(data)
	if err != nil {
		return nil, nil, err
	}
	var output bytes.Buffer
	var result *mp4.DecryptInfo
	for _, box := range boxes {
		if box.Type() == "pssh" {
			continue
		}
		if moov, ok := box.(*mp4.MoovBox); ok {
			info, err := mp4.DecryptInit(&mp4.InitSegment{Moov: moov})
			if err != nil {
				return nil, nil, fmt.Errorf("课堂媒体初始化失败: %w", err)
			}
			for _, track := range info.TrackInfos {
				if track.Sinf != nil && (track.Sinf.Schi == nil || track.Sinf.Schi.Tenc == nil || len(keys[hex.EncodeToString(track.Sinf.Schi.Tenc.DefaultKID)]) != 16) {
					return nil, nil, fmt.Errorf("课堂媒体与官方播放授权不匹配，请重新打开预览")
				}
			}
			result = &info
		}
		if err := box.Encode(&output); err != nil {
			return nil, nil, err
		}
	}
	if result == nil {
		return nil, nil, fmt.Errorf("课堂媒体缺少音视频轨信息")
	}
	return output.Bytes(), result, nil
}

func clearCourseSegment(data []byte, info mp4.DecryptInfo, keys map[string][]byte) (clear []byte, err error) {
	defer func() {
		if recover() != nil {
			clear, err = nil, fmt.Errorf("课堂媒体分片格式无效")
		}
	}()
	boxes, err := decodeCourseBoxes(data)
	if err != nil {
		return nil, err
	}
	var output bytes.Buffer
	for i := 0; i < len(boxes); i++ {
		if boxes[i].Type() != "moof" {
			continue // 其余内容只描述加密前的排布，播放不需要
		}
		if i+1 >= len(boxes) || boxes[i+1].Type() != "mdat" {
			return nil, fmt.Errorf("课堂媒体分片缺少媒体数据")
		}
		fragment := mp4.NewFragment()
		fragment.AddChild(boxes[i])
		fragment.AddChild(boxes[i+1])
		if err := mp4.DecryptFragmentWithKeys(fragment, info, nil, keys, true); err != nil {
			return nil, fmt.Errorf("课堂媒体分片处理失败: %w", err)
		}
		if err := fragment.Encode(&output); err != nil {
			return nil, err
		}
		i++
	}
	if output.Len() == 0 {
		return nil, fmt.Errorf("课堂媒体未包含可播放分片")
	}
	return output.Bytes(), nil
}
