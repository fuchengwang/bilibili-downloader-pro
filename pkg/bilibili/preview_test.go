package bilibili

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

func previewClient(t *testing.T, player, dash string) *Client {
	t.Helper()
	return &Client{httpClient: &http.Client{Transport: playurlTransport(func(r *http.Request) (*http.Response, error) {
		body := dash
		switch {
		case strings.HasSuffix(r.URL.Path, "/player/v2"):
			body = player
		case r.URL.Query().Get("fnval") == "1":
			// 720P 不存在时 B 站会给出更低的一档
			body = `{"code":0,"data":{"quality":16,"durl":[{"url":"https://v.test/16.mp4","backup_url":["https://b.test/16.mp4"]}]}}`
		}
		if r.URL.Query().Get("platform") == "html5" && r.URL.Query().Get("fnval") != "1" {
			body = `{"code":0,"data":{"dash":{"video":[{"id":32,"baseUrl":"https://open.test/32","codecs":"avc1.64001F","SegmentBase":{"indexRange":"901-1000"}}]}}}`
		}
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}}
}

func TestFetchPreviewCombinesDirectAndSeparateStreams(t *testing.T) {
	client := previewClient(t, `{"code":0,"data":{}}`, `{"code":0,"data":{"dash":{
		"video":[{"id":80,"baseUrl":"https://edge.test:8082/80","backupUrl":["https://v.test/80"],"codecs":"avc1.640032","mimeType":"video/mp4","SegmentBase":{"Initialization":"0-932","indexRange":"933-1272"}},
			{"id":32,"base_url":"https://v.test/32","codecs":"avc1.64001F","segment_base":{"initialization":"0-900","index_range":"901-1000"}},
			{"id":120,"baseUrl":"https://v.test/no-index","codecs":"hvc1"}],
		"audio":[{"id":1,"bandwidth":10,"baseUrl":"https://a.test/low","codecs":"mp4a.40.2","SegmentBase":{"indexRange":"8-9"}},
			{"id":2,"bandwidth":20,"baseUrl":"https://a.test/high","codecs":"mp4a.40.2","SegmentBase":{"indexRange":"8-9"}}]}}}`)
	info, err := client.FetchPreview(context.Background(), "BV1", 1, 2, 0, false, false)
	if err != nil || len(info.Qualities) != 3 {
		t.Fatalf("info=%+v err=%v", info, err)
	}
	if q := info.Qualities[0]; q.ID != 80 || len(q.MP4) != 0 || q.Video[0].Index != "933-1272" || !q.Video[0].Relay || q.Video[0].URLs[0] != "https://v.test/80" || len(q.Video[0].URLs) != 2 {
		t.Fatalf("unexpected separate stream: %+v", q)
	}
	if q := info.Qualities[1]; q.ID != 32 || len(q.Video) != 1 || q.Video[0].Relay || q.Video[0].URLs[0] != "https://open.test/32" || q.Video[0].Mime != "video/mp4" {
		t.Fatalf("unexpected snake_case stream: %+v", q)
	}
	if q := info.Qualities[2]; q.ID != 16 || len(q.MP4) != 2 {
		t.Fatalf("unexpected direct stream: %+v", q)
	}
	if info.Audio[0].URLs[0] != "https://a.test/high" {
		t.Fatalf("best audio should come first: %+v", info.Audio)
	}
}

func TestFetchPreviewDoesNotPassOffTrialClips(t *testing.T) {
	client := previewClient(t, `{"code":0,"data":{"is_upower_exclusive":true,"is_upower_play":false}}`, `{"code":0,"data":{}}`)
	if info, err := client.FetchPreview(context.Background(), "BV1", 1, 2, 0, false, false); err == nil {
		t.Fatalf("restricted video should not be previewed: %+v", info)
	}
}
