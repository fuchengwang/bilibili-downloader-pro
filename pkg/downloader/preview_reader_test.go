package downloader

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"testing"

	"bilibili_downloader/pkg/bilibili"

	"github.com/Eyevinn/mp4ff/mp4"
)

func TestPreviewReaderReadsClearSegmentsInMemory(t *testing.T) {
	for _, scheme := range []string{"cenc", "cbcs"} {
		t.Run(scheme, func(t *testing.T) {
			source, key, expected := encryptedCourseFixture(t, scheme)
			boxes, err := decodeCourseBoxes(source)
			if err != nil {
				t.Fatal(err)
			}
			var starts []int64 // 每一段的开头
			position := int64(0)
			for _, box := range boxes {
				if box.Type() == "moof" {
					starts = append(starts, position)
				}
				position += int64(box.Size())
			}
			starts = append(starts, position)
			preview := NewPreviewReader()
			preview.client = &http.Client{Transport: streamRoundTripperFunc(func(r *http.Request) (*http.Response, error) {
				if r.URL.Host == "broken.test" {
					return &http.Response{StatusCode: 403, Header: make(http.Header), Body: io.NopCloser(bytes.NewReader(nil)), Request: r}, nil
				}
				var from, to int64
				if _, err := fmt.Sscanf(r.Header.Get("Range"), "bytes=%d-%d", &from, &to); err != nil {
					return nil, err
				}
				return &http.Response{StatusCode: 206, Header: make(http.Header), Body: io.NopCloser(bytes.NewReader(source[from : to+1])), Request: r}, nil
			})}
			preview.current = &previewSession{
				keys:   map[string][]byte{courseTestKID: key},
				tracks: map[string]*previewSource{"1": {drm: true, urls: []string{"https://broken.test/a", "https://ok.test/a"}}, "2": {urls: []string{"https://ok.test/a"}}},
			}
			ctx := context.Background()
			if _, err := preview.Segment(ctx, "1", starts[0], starts[1]-1); err == nil {
				t.Fatal("a segment needs its head first")
			}
			head, err := preview.Head(ctx, "1", starts[0], starts[0]+8)
			if err != nil {
				t.Fatal(err)
			}
			clear, _ := base64.StdEncoding.DecodeString(head.Init)
			if bytes.Contains(clear, []byte("enca")) || !bytes.Contains(clear, []byte("mp4a")) {
				t.Fatal("the head should describe a clear track")
			}
			// 跳着读第三段，和拖动进度条时一样
			encoded, err := preview.Segment(ctx, "1", starts[2], starts[3]-1)
			if err != nil {
				t.Fatal(err)
			}
			segment, _ := base64.StdEncoding.DecodeString(encoded)
			parts, err := decodeCourseBoxes(segment)
			if err != nil || len(parts) != 2 {
				t.Fatalf("boxes=%d err=%v", len(parts), err)
			}
			if !bytes.Equal(parts[1].(*mp4.MdatBox).Data, bytes.Join(expected[14:], nil)) {
				t.Fatal("segment data was not restored")
			}
			plain, err := preview.Segment(ctx, "2", starts[0], starts[1]-1)
			if raw, _ := base64.StdEncoding.DecodeString(plain); err != nil || !bytes.Equal(raw, source[starts[0]:starts[1]]) {
				t.Fatalf("an ordinary track should pass through unchanged: %v", err)
			}
			preview.Close()
			if _, err := preview.Segment(ctx, "1", starts[2], starts[3]-1); err == nil {
				t.Fatal("a closed preview should stop reading")
			}
		})
	}
}

func TestPreviewReaderRejectsAnotherAuthorization(t *testing.T) {
	source, key, _ := encryptedCourseFixture(t, "cenc")
	boxes, err := decodeCourseBoxes(source)
	if err != nil {
		t.Fatal(err)
	}
	init := source[:boxes[0].Size()+boxes[1].Size()]
	if _, _, err := clearCourseInit(init, map[string][]byte{"other": key}); err == nil {
		t.Fatal("a mismatched authorization should fail")
	}
}

func TestPreviewReaderIgnoresLateRequests(t *testing.T) {
	open := func(p *PreviewReader, ticket int) (string, error) {
		info := &bilibili.PreviewInfo{Audio: []bilibili.PreviewTrack{{URLs: []string{"https://ok.test/a"}, Relay: true}}}
		err := p.Open(context.Background(), nil, ticket, info)
		return info.Audio[0].Source, err
	}
	p := NewPreviewReader()
	first, second := p.Begin(), p.Begin()
	id, err := open(p, second)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := open(p, first); err == nil {
		t.Fatal("an earlier request that finishes late should be refused")
	}
	if _, _, err := p.track(id); err != nil {
		t.Fatal("the latest preview should stay open")
	}
	pending := p.Begin()
	p.Close()
	if _, err := open(p, pending); err == nil || p.current != nil {
		t.Fatal("a request that finishes after closing should keep nothing")
	}
}
