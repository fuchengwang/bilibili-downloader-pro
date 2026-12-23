package bilibili

import (
	"context"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"bilibili_downloader/pkg/utils"
)

const libraryPageSize = 20

// FavoriteFolder 用户自己创建的收藏夹
type FavoriteFolder struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
	Count int    `json:"count"`
}

// LibraryItem 收藏、观看历史或全站列表中的一条视频
type LibraryItem struct {
	Key          string `json:"key"` // 列表内去重标识
	URL          string `json:"url"` // 可直接交给解析流程的链接
	Title        string `json:"title"`
	Subtitle     string `json:"subtitle"` // 历史中看到的分P或番剧单集
	Cover        string `json:"cover"`
	Owner        string `json:"owner"`
	DurationStr  string `json:"durationStr"`
	Time         int64  `json:"time"`  // 收藏、观看或发布时间
	Parts        int    `json:"parts"` // 稿件分P数
	Invalid      bool   `json:"invalid"`
	CollectionID int64  `json:"collectionId"` // 所属合集，0 表示不属于合集
	aid          int64
}

// LibraryPage 一页列表。Next 对调用方不透明，原样传回即可取下一页。
type LibraryPage struct {
	Items   []LibraryItem `json:"items"`
	Next    string        `json:"next"`
	HasMore bool          `json:"hasMore"`
}

type libraryResp[T any] struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    T      `json:"data"`
}

func getLibrary[T any](ctx context.Context, c *Client, path string, params url.Values) (T, error) {
	if !c.IsLoggedIn() {
		var zero T
		return zero, fmt.Errorf("请先登录 B 站账号")
	}
	return getPublic[T](ctx, c, path, params.Encode())
}

// getPublic 读取不登录也能访问的接口
func getPublic[T any](ctx context.Context, c *Client, path, query string) (T, error) {
	var resp libraryResp[T]
	var zero T
	if err := c.GetJSON(ctx, "https://api.bilibili.com"+path+"?"+query, &resp); err != nil {
		return zero, fmt.Errorf("加载失败，请检查网络后重试: %w", err)
	}
	if resp.Code == -101 {
		return zero, fmt.Errorf("登录已失效，请重新登录")
	}
	if resp.Code != 0 {
		return zero, fmt.Errorf("加载失败: %s (code=%d)", resp.Message, resp.Code)
	}
	return resp.Data, nil
}

// FetchFavoriteFolders 获取当前账号创建的收藏夹
func (c *Client) FetchFavoriteFolders(ctx context.Context) ([]FavoriteFolder, error) {
	mid, err := c.accountMid(ctx)
	if err != nil {
		return nil, err
	}
	data, err := getLibrary[struct {
		List []struct {
			ID         int64  `json:"id"`
			Title      string `json:"title"`
			MediaCount int    `json:"media_count"`
		} `json:"list"`
	}](ctx, c, "/x/v3/fav/folder/created/list-all", url.Values{"up_mid": {mid}})
	if err != nil {
		return nil, err
	}
	folders := make([]FavoriteFolder, 0, len(data.List))
	for _, f := range data.List {
		folders = append(folders, FavoriteFolder{ID: f.ID, Title: f.Title, Count: f.MediaCount})
	}
	return folders, nil
}

// A pasted cookie may contain only SESSDATA, so fall back to the profile.
func (c *Client) accountMid(ctx context.Context) (string, error) {
	if session := c.GetCookies(); session != nil && session.DedeUID != "" {
		return session.DedeUID, nil
	}
	info, err := c.GetUserInfo(ctx)
	if err != nil {
		return "", err
	}
	if !info.IsLogin {
		return "", fmt.Errorf("登录已失效，请重新登录")
	}
	return strconv.FormatInt(info.Mid, 10), nil
}

// FetchFavorites 分页读取收藏夹。allFolders 搜索全部收藏夹，B 站要求此时必须带关键词。
func (c *Client) FetchFavorites(ctx context.Context, folderID int64, keyword string, allFolders bool, cursor string) (*LibraryPage, error) {
	page, err := libraryPageNumber(cursor)
	if err != nil {
		return nil, err
	}
	keyword = strings.TrimSpace(keyword)
	params := url.Values{
		"media_id": {strconv.FormatInt(folderID, 10)},
		"pn":       {strconv.Itoa(page)},
		"ps":       {strconv.Itoa(libraryPageSize)},
		"order":    {"mtime"}, "type": {"0"}, "tid": {"0"}, "platform": {"web"},
	}
	if keyword != "" {
		params.Set("keyword", keyword)
		if allFolders {
			params.Set("type", "1")
		}
	}
	data, err := getLibrary[struct {
		HasMore bool `json:"has_more"`
		Medias  []struct {
			ID       int64  `json:"id"`
			Type     int    `json:"type"`
			Attr     int    `json:"attr"`
			BVID     string `json:"bvid"`
			Title    string `json:"title"`
			Cover    string `json:"cover"`
			Page     int    `json:"page"`
			Duration int    `json:"duration"`
			FavTime  int64  `json:"fav_time"`
			Upper    struct {
				Name string `json:"name"`
			} `json:"upper"`
		} `json:"medias"`
	}](ctx, c, "/x/v3/fav/resource/list", params)
	if err != nil {
		return nil, err
	}
	result := &LibraryPage{Items: []LibraryItem{}, HasMore: data.HasMore, Next: strconv.Itoa(page + 1)}
	for _, m := range data.Medias {
		item := LibraryItem{
			Key: fmt.Sprintf("%d-%d", m.Type, m.ID), Title: m.Title, Cover: m.Cover, Owner: m.Upper.Name,
			Time: m.FavTime, Parts: m.Page, Invalid: m.Attr != 0,
		}
		switch m.Type {
		case 2:
			item.URL = libraryVideoURL(m.BVID, 1)
			item.aid = m.ID
		case 24:
			item.URL = fmt.Sprintf("https://www.bilibili.com/bangumi/play/ep%d", m.ID)
		default: // 音频等无法下载的收藏
			continue
		}
		if m.Duration > 0 {
			item.DurationStr = utils.FormatDuration(m.Duration)
		}
		result.Items = append(result.Items, item)
	}
	c.markCollections(ctx, result.Items)
	return result, nil
}

// markCollections 标出属于合集的视频。收藏和历史接口不返回该信息，整页用一次批量查询补上；
// 标签只是提示，查询失败或过慢时照常显示列表。
func (c *Client) markCollections(ctx context.Context, items []LibraryItem) {
	var ids []string
	for _, item := range items {
		if item.aid > 0 && !item.Invalid {
			ids = append(ids, fmt.Sprintf("av%d", item.aid))
		}
	}
	if len(ids) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	cards, err := getPublic[map[string]struct {
		SeasonID int64 `json:"season_id"`
		Videos   int   `json:"videos"`
	}](ctx, c, "/x/article/cards", url.Values{"ids": {strings.Join(ids, ",")}}.Encode())
	if err != nil {
		return
	}
	for i := range items {
		card := cards[fmt.Sprintf("av%d", items[i].aid)]
		items[i].CollectionID = card.SeasonID
		if items[i].Parts == 0 { // 搜索结果不带分P数
			items[i].Parts = card.Videos
		}
	}
}

type historyEntry struct {
	Title      string `json:"title"`
	LongTitle  string `json:"long_title"`
	ShowTitle  string `json:"show_title"`
	Cover      string `json:"cover"`
	AuthorName string `json:"author_name"`
	ViewAt     int64  `json:"view_at"`
	Duration   int    `json:"duration"`
	Videos     int    `json:"videos"`
	History    struct {
		OID      int64  `json:"oid"`
		EPID     int64  `json:"epid"`
		BVID     string `json:"bvid"`
		Page     int    `json:"page"`
		Part     string `json:"part"`
		Business string `json:"business"`
	} `json:"history"`
}

// FetchWatchHistory 分页读取观看历史；有关键词时由 B 站搜索全部历史。
func (c *Client) FetchWatchHistory(ctx context.Context, keyword, cursor string) (*LibraryPage, error) {
	if keyword = strings.TrimSpace(keyword); keyword != "" {
		page, err := libraryPageNumber(cursor)
		if err != nil {
			return nil, err
		}
		data, err := getLibrary[struct {
			HasMore bool           `json:"has_more"`
			List    []historyEntry `json:"list"`
		}](ctx, c, "/x/web-interface/history/search", url.Values{
			"pn": {strconv.Itoa(page)}, "keyword": {keyword}, "business": {"archive"},
		})
		if err != nil {
			return nil, err
		}
		items := historyItems(data.List)
		c.markCollections(ctx, items)
		return &LibraryPage{Items: items, HasMore: data.HasMore, Next: strconv.Itoa(page + 1)}, nil
	}

	params := url.Values{"ps": {strconv.Itoa(libraryPageSize)}, "type": {"archive"}}
	if cursor != "" {
		position, err := url.ParseQuery(cursor)
		if err != nil {
			return nil, fmt.Errorf("无效的历史位置")
		}
		for _, name := range []string{"max", "view_at", "business"} {
			params.Set(name, position.Get(name))
		}
	}
	data, err := getLibrary[struct {
		Cursor struct {
			Max      int64  `json:"max"`
			ViewAt   int64  `json:"view_at"`
			Business string `json:"business"`
		} `json:"cursor"`
		List []historyEntry `json:"list"`
	}](ctx, c, "/x/web-interface/history/cursor", params)
	if err != nil {
		return nil, err
	}
	next := url.Values{
		"max":      {strconv.FormatInt(data.Cursor.Max, 10)},
		"view_at":  {strconv.FormatInt(data.Cursor.ViewAt, 10)},
		"business": {data.Cursor.Business},
	}.Encode()
	items := historyItems(data.List)
	c.markCollections(ctx, items)
	return &LibraryPage{
		Items: items,
		Next:  next,
		// Pages before the end may hold fewer than ps entries, so only an empty
		// page or a cursor that does not advance marks the end.
		HasMore: len(data.List) > 0 && data.Cursor.ViewAt > 0 && next != cursor,
	}, nil
}

func historyItems(entries []historyEntry) []LibraryItem {
	items := make([]LibraryItem, 0, len(entries))
	for _, e := range entries {
		h := e.History
		item := LibraryItem{
			Key: fmt.Sprintf("%s-%d-%d", h.Business, h.OID, h.EPID), Title: e.Title, Cover: e.Cover,
			Owner: e.AuthorName, Time: e.ViewAt, Parts: e.Videos,
		}
		switch h.Business {
		case "archive":
			if h.BVID == "" {
				continue
			}
			item.URL = libraryVideoURL(h.BVID, h.Page)
			item.aid = h.OID
			if e.Videos > 1 {
				item.Subtitle = partSubtitle(max(h.Page, 1), h.Part)
			}
		case "pgc", "cheese":
			if h.EPID <= 0 {
				continue
			}
			kind := "bangumi"
			if h.Business == "cheese" {
				kind = "cheese"
			}
			item.URL = fmt.Sprintf("https://www.bilibili.com/%s/play/ep%d", kind, h.EPID)
			item.Subtitle = e.ShowTitle
			if item.Subtitle == "" {
				item.Subtitle = e.LongTitle
			}
		default: // 直播、专栏等不是可下载的视频
			continue
		}
		if e.Duration > 0 {
			item.DurationStr = utils.FormatDuration(e.Duration)
		}
		items = append(items, item)
	}
	return items
}

// FetchSiteVideos 搜索全站视频，不需要登录；没有关键词时为空。
func (c *Client) FetchSiteVideos(ctx context.Context, keyword, cursor string) (*LibraryPage, error) {
	page, err := libraryPageNumber(cursor)
	if err != nil {
		return nil, err
	}
	result := &LibraryPage{Items: []LibraryItem{}, Next: strconv.Itoa(page + 1)}
	if keyword = strings.TrimSpace(keyword); keyword == "" {
		return result, nil
	}

	query, err := c.SignWbiParams(ctx, map[string]string{
		"search_type": "video", "keyword": keyword, "page": strconv.Itoa(page), "page_size": strconv.Itoa(libraryPageSize),
	})
	if err != nil {
		return nil, fmt.Errorf("加载失败，请检查网络后重试: %w", err)
	}
	data, err := getPublic[struct {
		NumPages int    `json:"numPages"`
		Voucher  string `json:"v_voucher"`
		Result   []struct {
			Type     string `json:"type"`
			AID      int64  `json:"aid"`
			BVID     string `json:"bvid"`
			Title    string `json:"title"`
			Pic      string `json:"pic"`
			Author   string `json:"author"`
			PubDate  int64  `json:"pubdate"`
			Duration string `json:"duration"`
		} `json:"result"`
	}](ctx, c, "/x/web-interface/wbi/search/type", query)
	if err != nil {
		return nil, err
	}
	// 请求过于频繁时返回成功但没有结果，不能当成“没有找到”。
	if data.Voucher != "" && len(data.Result) == 0 {
		return nil, fmt.Errorf("B 站暂时限制了搜索，请稍后重试")
	}
	result.HasMore = page < data.NumPages && len(data.Result) > 0
	for _, v := range data.Result {
		if v.Type != "video" || v.BVID == "" {
			continue
		}
		result.Items = append(result.Items, LibraryItem{
			Key: v.BVID, URL: libraryVideoURL(v.BVID, 1), Title: searchTitle(v.Title), Cover: v.Pic, Owner: v.Author,
			DurationStr: searchDuration(v.Duration), Time: v.PubDate, aid: v.AID,
		})
	}
	c.markCollections(ctx, result.Items)
	return result, nil
}

var searchHighlight = regexp.MustCompile(`</?em[^>]*>`)

// 搜索结果的标题带有高亮标签和转义字符。
func searchTitle(title string) string {
	return html.UnescapeString(searchHighlight.ReplaceAllString(title, ""))
}

// 搜索结果的时长写作“分:秒”，分钟可以超过 60 且不补零。
func searchDuration(text string) string {
	seconds := 0
	for _, part := range strings.Split(text, ":") {
		n, err := strconv.Atoi(part)
		if err != nil {
			return text
		}
		seconds = seconds*60 + n
	}
	return utils.FormatDuration(seconds)
}

// Uploaders often number part titles themselves ("P1. 引言", "50. 练习").
func partSubtitle(page int, title string) string {
	number := regexp.MustCompile(fmt.Sprintf(`^(?:[Pp]0*%d\b|0*%d\s*[.\-、·:：])[\s.\-、·:：]*`, page, page))
	return strings.TrimSpace(fmt.Sprintf("P%d %s", page, number.ReplaceAllString(strings.TrimSpace(title), "")))
}

// Always name the part: without it the parser treats a multi-part video as a
// whole and there is no single episode to download.
func libraryVideoURL(bvid string, page int) string {
	return fmt.Sprintf("https://www.bilibili.com/video/%s?p=%d", bvid, max(page, 1))
}

func libraryPageNumber(cursor string) (int, error) {
	if cursor == "" {
		return 1, nil
	}
	page, err := strconv.Atoi(cursor)
	if err != nil || page < 1 {
		return 0, fmt.Errorf("无效的页码")
	}
	return page, nil
}
