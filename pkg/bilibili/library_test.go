package bilibili

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

func libraryClient(body string, seen *url.URL) *Client {
	return &Client{
		cookieData: &CookieData{SessData: "session", DedeUID: "42"},
		httpClient: &http.Client{Transport: playurlTransport(func(r *http.Request) (*http.Response, error) {
			body := body
			if r.URL.Path == "/x/article/cards" {
				body = `{"code":0,"data":{"av1":{"season_id":77,"videos":6},"av2":{"season_id":0}}}`
			} else {
				*seen = *r.URL
			}
			return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
		})},
	}
}

func TestFavoritesPage(t *testing.T) {
	var seen url.URL
	c := libraryClient(`{"code":0,"data":{"has_more":true,"medias":[
		{"id":1,"type":2,"attr":0,"bvid":"BV1aaaaaaaaa","title":"多P","page":12,"duration":75,"fav_time":9,"upper":{"name":"UP"}},
		{"id":2,"type":2,"attr":9,"bvid":"BV1bbbbbbbbb","title":"已失效视频","page":1},
		{"id":3,"type":24,"attr":0,"bvid":"BV1ccccccccc","title":"番剧"},
		{"id":4,"type":12,"title":"音频"}]}}`, &seen)
	page, err := c.FetchFavorites(context.Background(), 7, " 关键 词 ", true, "3")
	if err != nil {
		t.Fatal(err)
	}
	q := seen.Query()
	if q.Get("pn") != "3" || q.Get("type") != "1" || q.Get("keyword") != "关键 词" || q.Get("media_id") != "7" {
		t.Fatalf("query=%v", q)
	}
	if len(page.Items) != 3 || !page.HasMore || page.Next != "4" {
		t.Fatalf("page=%+v", page)
	}
	if got := page.Items[0]; got.URL != "https://www.bilibili.com/video/BV1aaaaaaaaa?p=1" || got.Parts != 12 || got.DurationStr != "01:15" || got.Invalid {
		t.Fatalf("video=%+v", got)
	}
	if !page.Items[1].Invalid || page.Items[2].URL != "https://www.bilibili.com/bangumi/play/ep3" {
		t.Fatalf("items=%+v", page.Items)
	}
	// B 站拒绝不带关键词的跨收藏夹请求。
	if _, err = c.FetchFavorites(context.Background(), 7, "", true, ""); err != nil || seen.Query().Get("type") != "0" {
		t.Fatalf("browse query=%v err=%v", seen.Query(), err)
	}
}

func TestWatchHistoryPage(t *testing.T) {
	var seen url.URL
	c := libraryClient(`{"code":0,"data":{"cursor":{"max":5,"view_at":6,"business":"archive"},"list":[
		{"title":"多P","videos":3,"history":{"oid":1,"bvid":"BV1aaaaaaaaa","page":2,"part":"第二集","business":"archive"}},
		{"title":"番剧","show_title":"第1话","history":{"oid":2,"epid":88,"business":"pgc"}},
		{"title":"课程","history":{"oid":3,"epid":99,"business":"cheese"}},
		{"title":"直播","history":{"oid":4,"business":"live"}}]}}`, &seen)
	page, err := c.FetchWatchHistory(context.Background(), "", "")
	if err != nil {
		t.Fatal(err)
	}
	// 不足一页不代表到底。
	if len(page.Items) != 3 || !page.HasMore {
		t.Fatalf("page=%+v", page)
	}
	for i, want := range []string{"/video/BV1aaaaaaaaa?p=2", "/bangumi/play/ep88", "/cheese/play/ep99"} {
		if !strings.HasSuffix(page.Items[i].URL, want) {
			t.Errorf("url=%s want %s", page.Items[i].URL, want)
		}
	}
	if page.Items[0].Subtitle != "P2 第二集" || page.Items[1].Subtitle != "第1话" {
		t.Errorf("subtitles=%+v", page.Items)
	}
	again, err := c.FetchWatchHistory(context.Background(), "", page.Next)
	if err != nil {
		t.Fatal(err)
	}
	if q := seen.Query(); q.Get("max") != "5" || q.Get("view_at") != "6" || q.Get("business") != "archive" {
		t.Fatalf("cursor query=%v", q)
	}
	if again.HasMore {
		t.Fatal("a cursor that does not advance must end the list")
	}
}

func TestWatchHistorySearchAndErrors(t *testing.T) {
	var seen url.URL
	c := libraryClient(`{"code":0,"data":{"has_more":false,"list":[]}}`, &seen)
	page, err := c.FetchWatchHistory(context.Background(), "猫", "2")
	if err != nil || page.HasMore || page.Items == nil || seen.Path != "/x/web-interface/history/search" || seen.Query().Get("pn") != "2" {
		t.Fatalf("page=%+v url=%v err=%v", page, seen.String(), err)
	}
	c = libraryClient(`{"code":-101,"message":"账号未登录"}`, &seen)
	if _, err = c.FetchWatchHistory(context.Background(), "", ""); err == nil || !strings.Contains(err.Error(), "登录已失效") {
		t.Fatalf("err=%v", err)
	}
	c.cookieData = &CookieData{}
	if _, err = c.FetchFavoriteFolders(context.Background()); err == nil {
		t.Fatal("logged-out request must fail")
	}
}

func TestPartSubtitle(t *testing.T) {
	for _, tc := range []struct {
		page        int
		title, want string
	}{
		{1, "P1. 第17页", "P1 第17页"}, {1, "P1 - 第一单元", "P1 第一单元"}, {50, "50. 第112页", "P50 第112页"},
		{1, "P10 说明", "P1 P10 说明"}, {5, "50周年", "P5 50周年"}, {5, "5周年", "P5 5周年"}, {2, "", "P2"}, {2, "P02", "P2"},
	} {
		if got := partSubtitle(tc.page, tc.title); got != tc.want {
			t.Errorf("partSubtitle(%d, %q)=%q want %q", tc.page, tc.title, got, tc.want)
		}
	}
}

func TestCollectionMarks(t *testing.T) {
	items := func() []LibraryItem {
		return []LibraryItem{{aid: 1}, {aid: 2}, {aid: 1, Invalid: true}, {Title: "番剧"}}
	}
	marked := items()
	libraryClient("", new(url.URL)).markCollections(context.Background(), marked)
	if marked[0].CollectionID != 77 || marked[1].CollectionID != 0 || marked[3].CollectionID != 0 {
		t.Fatalf("marks=%+v", marked)
	}
	// 查询失败时列表不受影响。
	failing := &Client{cookieData: &CookieData{SessData: "session"}, httpClient: &http.Client{Transport: playurlTransport(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"code":-412,"message":"blocked"}`)), Request: r}, nil
	})}}
	plain := items()
	failing.markCollections(context.Background(), plain)
	if plain[0].CollectionID != 0 {
		t.Fatal("failed lookup must leave items unmarked")
	}
}

func TestSiteVideos(t *testing.T) {
	var seen url.URL
	c := libraryClient(`{"code":0,"data":{"numPages":2,"result":[
		{"type":"video","aid":1,"bvid":"BV1aaaaaaaaa","title":"<em class=\"keyword\">猫</em> &amp; 狗","duration":"75:5","author":"UP"},
		{"type":"ketang","aid":3,"bvid":"","title":"课程"}]}}`, &seen)
	c.wbiMixin, c.wbiCached = "ea1ac281041241e79e777623e666a13f", time.Now()
	c.cookieData = &CookieData{} // 不登录也能用
	page, err := c.FetchSiteVideos(context.Background(), " ", "")
	if err != nil || len(page.Items) != 0 || page.HasMore || seen.Path != "" {
		t.Fatalf("an empty search must not load anything: page=%+v url=%v err=%v", page, seen.String(), err)
	}
	page, err = c.FetchSiteVideos(context.Background(), "猫 狗", "1")
	if err != nil || len(page.Items) != 1 || !page.HasMore || seen.Query().Get("keyword") != "猫 狗" || seen.Query().Get("w_rid") == "" {
		t.Fatalf("page=%+v url=%v err=%v", page, seen.String(), err)
	}
	if got := page.Items[0]; got.Title != "猫 & 狗" || got.DurationStr != "01:15:05" || got.Parts != 6 || got.CollectionID != 77 {
		t.Fatalf("search=%+v", got)
	}
	if page, err = c.FetchSiteVideos(context.Background(), "猫 狗", "2"); err != nil || page.HasMore {
		t.Fatalf("last page=%+v err=%v", page, err)
	}

	c = libraryClient(`{"code":0,"data":{"v_voucher":"x"}}`, &seen)
	c.wbiMixin, c.wbiCached = "ea1ac281041241e79e777623e666a13f", time.Now()
	if _, err = c.FetchSiteVideos(context.Background(), "猫", ""); err == nil {
		t.Fatal("a rate-limited search must not look like an empty result")
	}
}
