package bilibili

import (
	"context"
	"fmt"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
)

// PreviewTrack 是一路可以按字节范围读取的画面或声音。
type PreviewTrack struct {
	URLs   []string `json:"urls"`
	Mime   string   `json:"mime"`
	Codecs string   `json:"codecs"`
	Index  string   `json:"index"` // 分段索引在文件中的字节范围，初始化数据在它之前
	// 需要由后端读取的流，界面只拿到编号。
	Source string `json:"source"`
	Relay  bool   `json:"-"` // 地址校验来源，界面直接读取会被拒绝
	DRMURI string `json:"-"`
}

// PreviewQuality 是一个清晰度。MP4 含声音，可直接播放；Video 只有画面，需与 Audio 同时播放。
type PreviewQuality struct {
	ID    int            `json:"id"`
	Label string         `json:"label"`
	MP4   []string       `json:"mp4"`
	Video []PreviewTrack `json:"video"`
}

type PreviewInfo struct {
	Qualities []PreviewQuality `json:"qualities"`
	Audio     []PreviewTrack   `json:"audio"`
}

// 预览看重马上能播。带特殊端口的边缘节点时常不回应，排在常规节点之后；下载仍按 B 站给的顺序。
func previewURLs(baseURL string, backupURLs []string) []string {
	urls := collectSortedCDNs(baseURL, backupURLs)
	edge := func(raw string) bool {
		u, err := url.Parse(raw)
		return err != nil || u.Port() != "" && u.Port() != "443"
	}
	sort.SliceStable(urls, func(i, j int) bool { return !edge(urls[i]) && edge(urls[j]) })
	return urls
}

func previewTrack(s DashStream, kind string) (PreviewTrack, bool) {
	track := PreviewTrack{URLs: previewURLs(s.BaseURL, s.BackupURL), Mime: s.MimeType, Codecs: s.Codecs, Index: s.IndexRange, DRMURI: s.BiliDRMURI}
	if track.Mime == "" {
		track.Mime = kind + "/mp4"
	}
	return track, len(track.URLs) > 0 && track.Codecs != "" && track.Index != ""
}

// FetchPreview 获取边下边播所需的地址，不写入任何文件。
func (c *Client) FetchPreview(ctx context.Context, bvid string, aid, cid, epid int64, isBangumi, isCheese bool) (*PreviewInfo, error) {
	byID := make(map[int]*PreviewQuality)
	quality := func(id int) *PreviewQuality {
		if byID[id] == nil {
			label := QualityMap[id]
			if label == "" {
				label = fmt.Sprintf("%dP", id)
			}
			byID[id] = &PreviewQuality{ID: id, Label: label, MP4: []string{}, Video: []PreviewTrack{}}
		}
		return byID[id]
	}

	// 普通视频另有 720P 和 360P 的完整 MP4，未登录也能播放。
	var wg sync.WaitGroup
	simple := make([]struct {
		id   int
		urls []string
	}, 2)
	if !isBangumi && !isCheese && epid == 0 {
		for i, id := range []int{64, 16} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				simple[i].id, simple[i].urls = c.previewMP4(ctx, bvid, aid, cid, id)
			}()
		}
	}
	var open *DashData
	if !isBangumi && !isCheese && epid == 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			open = c.previewDash(ctx, bvid, aid, cid)
		}()
	}
	resp, err := c.requestPlayURL(ctx, bvid, aid, cid, epid, isBangumi, isCheese)
	wg.Wait()
	if err != nil {
		// 明确没有观看权限时，MP4 接口可能只给试看片段，不能当作完整视频。
		if kind := PlaybackErrorInfo(err).Kind; kind != "unavailable" && kind != "network" {
			return nil, err
		}
	}
	for _, s := range simple {
		if len(s.urls) > 0 {
			quality(s.id).MP4 = s.urls
		}
	}

	info := &PreviewInfo{Audio: []PreviewTrack{}}
	add := func(dash *DashData, relay bool) {
		if dash == nil {
			return
		}
		have := make(map[int]bool) // 能直接读取的清晰度不再经后端
		for id, q := range byID {
			have[id] = len(q.Video) > 0
		}
		for _, s := range dash.Video {
			if track, ok := previewTrack(s, "video"); ok && !have[s.ID] {
				track.Relay = relay
				q := quality(s.ID)
				q.Video = append(q.Video, track)
			}
		}
		if len(info.Audio) > 0 {
			return
		}
		audio := slices.Clone(dash.Audio)
		sort.SliceStable(audio, func(i, j int) bool { return audio[i].Bandwidth > audio[j].Bandwidth })
		for _, s := range audio {
			if track, ok := previewTrack(s, "audio"); ok && strings.HasPrefix(track.Codecs, "mp4a") {
				track.Relay = relay
				info.Audio = append(info.Audio, track)
			}
		}
	}
	add(open, false)
	if dash := resp.getDash(); dash != nil && !resp.isPreview() {
		add(dash, true)
	}
	for _, q := range byID {
		info.Qualities = append(info.Qualities, *q)
	}
	sort.Slice(info.Qualities, func(i, j int) bool { return info.Qualities[i].ID > info.Qualities[j].ID })
	if len(info.Qualities) == 0 {
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("这个视频暂时无法预览")
	}
	return info, nil
}

// ResolvePreviewKeys 与下载使用同一套官方播放授权，每集通常只需申请一次。
func (c *Client) ResolvePreviewKeys(ctx context.Context, tracks []*PreviewTrack) (map[string][]byte, error) {
	uris := make([]string, 0, len(tracks))
	for _, track := range tracks {
		uris = append(uris, track.DRMURI)
	}
	return c.ResolveCourseKeys(ctx, &StreamSelection{courseDRM: &courseStreamDRM{uris: uris}})
}

// previewDash 使用移动网页的接口：清晰度相同，地址不校验来源，也不会分到不稳定的边缘节点。
func (c *Client) previewDash(ctx context.Context, bvid string, aid, cid int64) *DashData {
	params := url.Values{
		"cid": {strconv.FormatInt(cid, 10)}, "qn": {"127"}, "fnval": {"4048"}, "fourk": {"1"},
		"platform": {"html5"}, "high_quality": {"1"},
	}
	if bvid != "" {
		params.Set("bvid", bvid)
	} else {
		params.Set("avid", strconv.FormatInt(aid, 10))
	}
	var resp playurlAPIResp
	if err := c.GetJSON(ctx, "https://api.bilibili.com/x/player/playurl?"+params.Encode(), &resp); err != nil || resp.Code != 0 || resp.isPreview() {
		return nil
	}
	return resp.getDash()
}

// previewMP4 返回 B 站实际给出的清晰度；多段视频无法直接播放，视为没有。
func (c *Client) previewMP4(ctx context.Context, bvid string, aid, cid int64, quality int) (int, []string) {
	params := url.Values{
		"cid": {strconv.FormatInt(cid, 10)}, "qn": {strconv.Itoa(quality)},
		"fnval": {"1"}, "platform": {"html5"}, "high_quality": {"1"},
	}
	if bvid != "" {
		params.Set("bvid", bvid)
	} else {
		params.Set("avid", strconv.FormatInt(aid, 10))
	}
	var resp struct {
		Code int `json:"code"`
		Data struct {
			Quality int `json:"quality"`
			Durl    []struct {
				URL       string   `json:"url"`
				BackupURL []string `json:"backup_url"`
			} `json:"durl"`
		} `json:"data"`
	}
	if err := c.GetJSON(ctx, "https://api.bilibili.com/x/player/playurl?"+params.Encode(), &resp); err != nil || resp.Code != 0 || len(resp.Data.Durl) != 1 {
		return 0, nil
	}
	return resp.Data.Quality, previewURLs(resp.Data.Durl[0].URL, resp.Data.Durl[0].BackupURL)
}
