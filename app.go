package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	"bilibili_downloader/pkg/bilibili"
	"bilibili_downloader/pkg/config"
	"bilibili_downloader/pkg/downloader"
	"bilibili_downloader/pkg/license"
	"bilibili_downloader/pkg/updater"
	"bilibili_downloader/pkg/utils"

	wailsRuntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

type licenseChecker interface {
	CheckStatus(context.Context, bool) (*license.LicenseStatus, error)
	Activate(context.Context, string) (*license.LicenseStatus, error)
	Deactivate(context.Context) error
}

type LicenseResult struct {
	Success bool                   `json:"success"`
	Message string                 `json:"message"`
	Data    *license.LicenseStatus `json:"data,omitempty"`
}

// App struct
type App struct {
	ctx              context.Context
	biliClient       *bilibili.Client
	downMgr          *downloader.DownloadManager
	cfgMgr           *config.ConfigManager
	license          licenseChecker
	downMu           sync.Mutex
	updates          *updater.Manager
	updateInitError  string
	updateStartup    sync.Once
	windowReady      atomic.Bool
	selectionDetails selectionCache[string, *bilibili.VideoDetail]
	selectionParts   selectionCache[bilibili.EpisodeInfo, *bilibili.CollectionVideo]
	previews         *downloader.PreviewReader
	wasMaximised     bool
}

// NewApp creates a new App application struct
func NewApp(licenseClient licenseChecker) *App {
	return &App{
		biliClient: bilibili.GetDefaultClient(),
		cfgMgr:     config.GetManager(),
		license:    licenseClient,
		previews:   downloader.NewPreviewReader(),
	}
}

// startup is called when the app starts. The context is saved
// so we can call the runtime methods
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	wailsRuntime.EventsOnce(ctx, "app:ready", func(...interface{}) {
		a.windowReady.Store(true)
		a.ShowMainWindow()
		if a.updates != nil {
			a.updates.MarkOpened()
		}
	})
	if a.updates != nil {
		a.updates.SetCallback(func(state updater.State) { wailsRuntime.EventsEmit(ctx, "update:state", state) })
	}
	status, err := a.license.CheckStatus(ctx, false)
	if err == nil && status != nil && status.IsActivated {
		a.ensureDownloadManager()
	}
}

func (a *App) ensureDownloadManager() *downloader.DownloadManager {
	a.downMu.Lock()
	defer a.downMu.Unlock()
	if a.downMgr != nil {
		return a.downMgr
	}
	a.downMgr = downloader.GetManager()
	// 注册下载管理器的状态变更回调，通过 Wails 事件广播至前端
	a.downMgr.SetCallback(func(t *downloader.DownloadTask) {
		wailsRuntime.EventsEmit(a.ctx, "task:progress", t)
		wailsRuntime.EventsEmit(a.ctx, "task:update", t)
		if t.Status == downloader.StatusCompleted {
			wailsRuntime.EventsEmit(a.ctx, "task:completed", t)
		} else if t.Status == downloader.StatusError {
			wailsRuntime.EventsEmit(a.ctx, "task:error", t)
		}
	})
	a.downMgr.SetBatchCallback(func(tasks []*downloader.DownloadTask) {
		wailsRuntime.EventsEmit(a.ctx, "task:batch-update", tasks)
	})
	return a.downMgr
}

func (a *App) currentDownloadManager() *downloader.DownloadManager {
	a.downMu.Lock()
	defer a.downMu.Unlock()
	return a.downMgr
}

func (a *App) requireLicense() error {
	status, err := a.license.CheckStatus(context.Background(), false)
	if err != nil || status == nil || !status.IsActivated {
		return fmt.Errorf("BBDown Pro 尚未激活")
	}
	a.ensureDownloadManager()
	return nil
}

// CheckLicense 供启动页检查本机授权，本地有效时不会阻塞等待网络。
func (a *App) CheckLicense(forceOnline bool) LicenseResult {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	status, err := a.license.CheckStatus(ctx, forceOnline)
	if err != nil || status == nil || !status.IsActivated {
		message := "请输入激活码后继续使用"
		if status != nil && status.Message != "" {
			message = status.Message
		} else if err != nil {
			message = err.Error()
		}
		return LicenseResult{Message: message, Data: status}
	}
	a.ensureDownloadManager()
	return LicenseResult{Success: true, Message: status.Message, Data: status}
}

// ActivateLicense 首次联网绑定当前设备，成功后立即开放下载功能。
func (a *App) ActivateLicense(key string) LicenseResult {
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	status, err := a.license.Activate(ctx, key)
	if err != nil {
		return LicenseResult{Message: err.Error()}
	}
	a.ensureDownloadManager()
	return LicenseResult{Success: true, Message: "激活成功", Data: status}
}

// DeactivateLicense 联网释放本机名额，成功后清除本地授权并暂停当前下载。
func (a *App) DeactivateLicense() LicenseResult {
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	if err := a.license.Deactivate(ctx); err != nil {
		return LicenseResult{Message: err.Error()}
	}
	if downMgr := a.currentDownloadManager(); downMgr != nil {
		downMgr.PauseAll()
	}
	return LicenseResult{Success: true, Message: "本机已解绑"}
}

// domReady starts update bookkeeping; the frontend shows the window after applying its theme.
func (a *App) domReady(ctx context.Context) {
	a.updateStartup.Do(func() {
		if a.updates == nil {
			return
		}
		go func() {
			timer := time.NewTimer(3 * time.Second)
			defer timer.Stop()
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
			}
			a.updates.CheckOnStartup(ctx)
		}()
	})
}

// ShowMainWindow brings the window to the foreground and unminimizes it
func (a *App) ShowMainWindow() {
	if a.windowReady.Load() && a.ctx != nil {
		wailsRuntime.WindowShow(a.ctx)
		wailsRuntime.WindowUnminimise(a.ctx)
		wailsRuntime.EventsEmit(a.ctx, "app:wakeup")
	}
}

// ParseURL 解析用户输入的链接或 ID，返回视频及全部分P详情
func (a *App) ParseURL(input string) (*bilibili.VideoDetail, error) {
	if err := a.requireLicense(); err != nil {
		return nil, err
	}
	target, err := a.biliClient.ParseInput(a.ctx, input)
	if err != nil {
		return nil, err
	}
	detail, err := a.biliClient.FetchVideoDetail(a.ctx, target)
	if err == nil {
		a.rememberSelectionDetail(target, detail)
	}
	return detail, err
}

// GetCollectionVideoParts resolves a collection entry independently so the
// selector can report progress and failures without blocking the application.
func (a *App) GetCollectionVideoParts(video bilibili.EpisodeInfo) (*bilibili.CollectionVideo, error) {
	if err := a.requireLicense(); err != nil {
		return nil, err
	}
	return a.cachedCollectionParts(a.ctx, video)
}

func (a *App) cachedCollectionParts(ctx context.Context, video bilibili.EpisodeInfo) (*bilibili.CollectionVideo, error) {
	if group, ok := a.selectionParts.get(video); ok {
		return group, nil
	}
	group, err := a.biliClient.FetchCollectionVideoParts(ctx, video)
	if err == nil {
		a.selectionParts.put(video, group, 2048)
	}
	return group, err
}

// GetAvailableQualities 获取指定分P在当前登录状态下的全部可用清晰度
func (a *App) GetAvailableQualities(bvid string, aid, cid, epid int64, isBangumi, isCheese bool) ([]bilibili.QualityOption, error) {
	if err := a.requireLicense(); err != nil {
		return nil, err
	}
	return a.biliClient.GetAvailableQualities(a.ctx, bvid, aid, cid, epid, isBangumi, isCheese)
}

// GetPlaybackInfo 同时返回画质与明确的播放权限提示，供解析和选集界面共用。
func (a *App) GetPlaybackInfo(bvid string, aid, cid, epid int64, isBangumi, isCheese bool) (*bilibili.PlaybackInfo, error) {
	if err := a.requireLicense(); err != nil {
		return nil, err
	}
	return a.biliClient.GetPlaybackInfo(a.ctx, bvid, aid, cid, epid, isBangumi, isCheese), nil
}

// GetPreview 获取一集视频边下边播所需的地址
func (a *App) GetPreview(bvid string, aid, cid, epid int64, isBangumi, isCheese bool) (*bilibili.PreviewInfo, error) {
	if err := a.requireLicense(); err != nil {
		return nil, err
	}
	ticket := a.previews.Begin()
	info, err := a.biliClient.FetchPreview(a.ctx, bvid, aid, cid, epid, isBangumi, isCheese)
	if err != nil {
		return nil, err
	}
	if err := a.previews.Open(a.ctx, a.biliClient, ticket, info); err != nil {
		return nil, err
	}
	return info, nil
}

// ReadPreviewHead 读取界面无法直接读取的一路流的开头
func (a *App) ReadPreviewHead(track string, indexStart, indexEnd int64) (*downloader.PreviewHead, error) {
	if err := a.requireLicense(); err != nil {
		return nil, err
	}
	return a.previews.Head(a.ctx, track, indexStart, indexEnd)
}

// ReadPreviewSegment 读取其中一段，返回 base64 数据
func (a *App) ReadPreviewSegment(track string, from, to int64) (string, error) {
	if err := a.requireLicense(); err != nil {
		return "", err
	}
	return a.previews.Segment(a.ctx, track, from, to)
}

// ClosePreview 结束预览并丢弃播放授权
func (a *App) ClosePreview() {
	a.previews.Close()
}

// SetPreviewFullscreen 让窗口跟随预览全屏。Windows 的网页全屏只铺满软件窗口；Mac 由系统处理。
func (a *App) SetPreviewFullscreen(on bool) {
	if runtime.GOOS != "windows" || on == wailsRuntime.WindowIsFullscreen(a.ctx) {
		return
	}
	if on {
		a.wasMaximised = wailsRuntime.WindowIsMaximised(a.ctx)
		wailsRuntime.WindowFullscreen(a.ctx)
		return
	}
	wailsRuntime.WindowUnfullscreen(a.ctx)
	if a.wasMaximised {
		// 退回最大化时页面不会重新适应高度，底部会被裁掉，重新最大化一次才会更新
		wailsRuntime.WindowUnmaximise(a.ctx)
		wailsRuntime.WindowMaximise(a.ctx)
	}
}

// AddDownloadTasks 添加一集或多集下载任务
func (a *App) AddDownloadTasks(req downloader.DownloadRequest) ([]*downloader.DownloadTask, error) {
	if err := a.requireLicense(); err != nil {
		return nil, err
	}
	downMgr := a.currentDownloadManager()
	if downMgr == nil {
		return nil, fmt.Errorf("下载管理器不可用")
	}
	// 先获取视频完整信息以匹配选中的 CID
	var targetType bilibili.TargetType = bilibili.TargetNormal
	var epidStr, ssidStr string
	if req.IsBangumi || req.IsCheese {
		targetType = bilibili.TargetBangumi
		if req.IsCheese {
			targetType = bilibili.TargetCheese
		}
		if req.EPID > 0 {
			epidStr = fmt.Sprintf("%d", req.EPID)
		}
		if req.SSID > 0 {
			ssidStr = fmt.Sprintf("%d", req.SSID)
		}
	}
	target := &bilibili.ParsedTarget{
		Type: targetType,
		BVID: req.BVID,
		AID:  fmt.Sprintf("%d", req.AID),
		EPID: epidStr,
		SSID: ssidStr,
		Page: req.SourcePage,
	}
	var err error
	detail, cached := a.selectionDetails.get(selectionDetailKey(*target))
	if !cached {
		detail, err = a.biliClient.FetchVideoDetail(a.ctx, target)
		if err != nil {
			return nil, fmt.Errorf("无法获取集数元数据: %w", err)
		}
		a.rememberSelectionDetail(target, detail)
	}
	req.IsCheese = detail.Type == bilibili.TargetCheese
	req.IsBangumi = detail.Type == bilibili.TargetBangumi
	if req.IsCheese {
		req.SSID = detail.SeasonID
	}
	req.CollectionID = detail.CollectionID
	req.IsCollection = detail.IsCollection

	cidMap := make(map[int64]bool)
	for _, cid := range req.Episodes {
		cidMap[cid] = true
	}

	episodes := detail.Episodes
	if len(req.NestedVideos) > 0 && detail.CollectionID == 0 {
		return nil, fmt.Errorf("该视频不属于可识别的合集")
	}
	if detail.CollectionID > 0 {
		episodes, err = collectionSelection(a.ctx, detail.Episodes, req.NestedVideos, req.Episodes,
			func(ctx context.Context, episode bilibili.EpisodeInfo) (*bilibili.CollectionVideo, error) {
				if group := detail.CollectionVideos[episode.BVID]; group != nil {
					return group, nil
				}
				return a.cachedCollectionParts(ctx, episode)
			})
		if err != nil {
			return nil, err
		}
	}

	var selected []bilibili.EpisodeInfo
	for _, ep := range episodes {
		if cidMap[ep.CID] {
			selected = append(selected, ep)
		}
	}
	accepted, err := downMgr.AddDownloadTasks(&req, selected)
	if err != nil {
		return nil, err
	}
	// Serialize one final locked snapshot, rather than copying the entire task
	// history again for every selected part. Never return worker-owned pointers.
	snapshots := make(map[string]*downloader.DownloadTask)
	for _, task := range downMgr.GetTasks() {
		snapshots[task.ID] = task
	}
	var added []*downloader.DownloadTask
	for _, acceptedTask := range accepted {
		if task := snapshots[acceptedTask.ID]; task != nil {
			added = append(added, task)
		}
	}

	if len(added) == 0 {
		return nil, fmt.Errorf("未选择任何有效集数")
	}

	return added, nil
}

// PauseTask 暂停单个任务
func (a *App) PauseTask(id string) error {
	downMgr := a.currentDownloadManager()
	if downMgr == nil {
		return nil
	}
	return downMgr.PauseTask(id)
}

// ResumeTask 继续单个任务
func (a *App) ResumeTask(id string) error {
	if err := a.requireLicense(); err != nil {
		return err
	}
	return a.currentDownloadManager().ResumeTask(id)
}

// CancelTask 取消单个任务
func (a *App) CancelTask(id string) error {
	downMgr := a.currentDownloadManager()
	if downMgr == nil {
		return nil
	}
	return downMgr.CancelTask(id)
}

// DeleteTask 删除任务记录
func (a *App) DeleteTask(id string, deleteFile bool) error {
	downMgr := a.currentDownloadManager()
	if downMgr == nil {
		return nil
	}
	return downMgr.DeleteTask(id, deleteFile)
}

// PauseAllTasks 暂停全部任务
func (a *App) PauseAllTasks() error {
	downMgr := a.currentDownloadManager()
	if downMgr == nil {
		return nil
	}
	return downMgr.PauseAll()
}

// ResumeAllTasks 继续全部任务
func (a *App) ResumeAllTasks() error {
	if err := a.requireLicense(); err != nil {
		return err
	}
	return a.currentDownloadManager().ResumeAll()
}

// ReorderTasks 调整下载队列顺序（持久化并按新顺序调度）
func (a *App) ReorderTasks(orderedIDs []string) error {
	if err := a.requireLicense(); err != nil {
		return err
	}
	downMgr := a.currentDownloadManager()
	if downMgr == nil {
		return nil
	}
	return downMgr.ReorderTasks(orderedIDs)
}

// PrioritizeTasks 将指定任务置顶优先下载（必要时温和抢占末位下载槽位）
func (a *App) PrioritizeTasks(ids []string) error {
	if err := a.requireLicense(); err != nil {
		return err
	}
	downMgr := a.currentDownloadManager()
	if downMgr == nil {
		return nil
	}
	return downMgr.PrioritizeTasks(ids)
}

// ClearCompletedTasks 清理已完成任务列表 (可选择是否同时删除本地文件)
func (a *App) ClearCompletedTasks(deleteFile bool) error {
	downMgr := a.currentDownloadManager()
	if downMgr == nil {
		return nil
	}
	return downMgr.ClearCompleted(deleteFile)
}

// GetTasks 获取全部任务列表
func (a *App) GetTasks() []*downloader.DownloadTask {
	downMgr := a.currentDownloadManager()
	if downMgr == nil {
		return []*downloader.DownloadTask{}
	}
	return downMgr.GetTasks()
}

// GetSettings 获取设置
func (a *App) GetSettings() config.Settings {
	return a.cfgMgr.Get()
}

// SaveSettings 保存设置
func (a *App) SaveSettings(s config.Settings) error {
	previousTheme := a.cfgMgr.Get().Theme
	if err := a.cfgMgr.Save(s); err != nil {
		return err
	}
	if theme := a.cfgMgr.Get().Theme; theme != previousTheme {
		applyNativeWindowAppearance(theme)
	}
	return nil
}

// SelectDirectory 弹出系统原生文件夹选择对话框
func (a *App) SelectDirectory() (string, error) {
	current := a.cfgMgr.Get().DownloadDir
	if fi, err := os.Stat(current); err != nil || !fi.IsDir() {
		current = config.DefaultDownloadDir()
	}
	res, err := wailsRuntime.OpenDirectoryDialog(a.ctx, wailsRuntime.OpenDialogOptions{
		DefaultDirectory: current,
		Title:            "选择下载保存目录",
	})
	if err != nil {
		return "", err
	}
	if res != "" {
		s := a.cfgMgr.Get()
		s.DownloadDir = res
		if err := a.cfgMgr.Save(s); err != nil {
			return "", fmt.Errorf("保存下载目录失败: %w", err)
		}
	}
	return res, nil
}

// OpenDirectory 在系统资源管理器中打开指定目录或文件所在位置
func (a *App) OpenDirectory(path string) error {
	if path == "" {
		path = a.cfgMgr.Get().DownloadDir
	}
	return utils.OpenDirectory(path)
}

// CheckFileExists 检查指定本地路径文件是否存在且非目录
func (a *App) CheckFileExists(path string) bool {
	if path == "" {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

// CheckHistoryFiles leaves inaccessible locations unknown instead of treating
// them as deleted. A missing parent directory may be an offline volume.
var historyStatSlots = make(chan struct{}, 8)

func (a *App) CheckHistoryFiles(paths []string) map[string]string {
	unique := make(map[string]bool, len(paths))
	var jobsPaths []string
	for _, path := range paths {
		if !unique[path] {
			unique[path] = true
			jobsPaths = append(jobsPaths, path)
		}
	}
	paths = jobsPaths
	results := make(map[string]string, len(paths))
	if len(paths) == 0 {
		return results
	}
	jobs := make(chan string, len(paths))
	type result struct{ path, state string }
	completed := make(chan result, len(paths))
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for _, path := range paths {
		results[path] = "unknown"
		jobs <- path
	}
	close(jobs)
	for i := 0; i < min(8, len(paths)); i++ {
		go func() {
			for {
				var path string
				select {
				case <-ctx.Done():
					return
				case p, ok := <-jobs:
					if !ok {
						return
					}
					path = p
				}
				select {
				case <-ctx.Done():
					return
				case historyStatSlots <- struct{}{}:
				}
				state := "unknown"
				if path != "" && filepath.IsAbs(path) {
					info, err := os.Stat(path)
					if err == nil && info.Mode().IsRegular() && info.Size() > 0 {
						state = "present"
					} else if os.IsNotExist(err) {
						if parent, parentErr := os.Stat(filepath.Dir(path)); parentErr == nil && parent.IsDir() {
							state = "missing"
						}
					}
				}
				<-historyStatSlots
				select {
				case completed <- result{path, state}:
				case <-ctx.Done():
					return
				}
			}
		}()
	}
	for range paths {
		select {
		case r := <-completed:
			results[r.path] = r.state
		case <-ctx.Done():
			return results
		}
	}
	return results
}

// RemoveMissingHistoryRecords only removes confirmed missing completed records.
// It never removes media or temporary files.
func (a *App) RemoveMissingHistoryRecords(candidates map[string]string) ([]string, error) {
	mgr := a.currentDownloadManager()
	if mgr == nil {
		return nil, fmt.Errorf("下载管理器不可用")
	}
	paths := make([]string, 0, len(candidates))
	for _, path := range candidates {
		paths = append(paths, path)
	}
	states := a.CheckHistoryFiles(paths)
	confirmed := make(map[string]string)
	for id, path := range candidates {
		if states[path] == "missing" {
			confirmed[id] = path
		}
	}
	return mgr.RemoveCompletedRecords(confirmed)
}

// OpenFile 使用系统默认播放器打开已下载的视频文件
func (a *App) OpenFile(path string) error {
	if path == "" {
		return fmt.Errorf("文件路径为空")
	}
	if !a.CheckFileExists(path) {
		return fmt.Errorf("FILE_NOT_FOUND")
	}
	return utils.OpenFile(path)
}

// OpenNativeBrowserLogin 调起底层系统原生独立浏览器窗口进行登录（避开 iframe 隔离）
func (a *App) OpenNativeBrowserLogin() error {
	return a.biliClient.OpenNativeBrowserLogin(a.ctx)
}

// GenerateQRCode 获取二维码登录信息
func (a *App) GenerateQRCode() (*bilibili.QRCodeInfo, error) {
	return a.biliClient.GenerateQRCode(a.ctx)
}

// PollQRCode 轮询二维码扫码状态
func (a *App) PollQRCode(key string) (*bilibili.QRStatus, error) {
	return a.biliClient.PollQRCode(a.ctx, key)
}

// GetCachedUserInfo reads the last account profile locally for the first frame.
func (a *App) GetCachedUserInfo() *bilibili.UserInfo {
	return a.biliClient.GetCachedUserInfo()
}

// GetUserInfo 获取当前登录用户信息
func (a *App) GetUserInfo() (*bilibili.UserInfo, error) {
	return a.biliClient.GetUserInfo(a.ctx)
}

// GetFavoriteFolders 获取当前账号的收藏夹
func (a *App) GetFavoriteFolders() ([]bilibili.FavoriteFolder, error) {
	if err := a.requireLicense(); err != nil {
		return nil, err
	}
	return a.biliClient.FetchFavoriteFolders(a.ctx)
}

// GetFavorites 分页读取或搜索收藏
func (a *App) GetFavorites(folderID int64, keyword string, allFolders bool, cursor string) (*bilibili.LibraryPage, error) {
	if err := a.requireLicense(); err != nil {
		return nil, err
	}
	return a.biliClient.FetchFavorites(a.ctx, folderID, keyword, allFolders, cursor)
}

// GetWatchHistory 分页读取或搜索观看历史
func (a *App) GetWatchHistory(keyword, cursor string) (*bilibili.LibraryPage, error) {
	if err := a.requireLicense(); err != nil {
		return nil, err
	}
	return a.biliClient.FetchWatchHistory(a.ctx, keyword, cursor)
}

// GetSiteVideos 分页搜索全站视频
func (a *App) GetSiteVideos(keyword, cursor string) (*bilibili.LibraryPage, error) {
	if err := a.requireLicense(); err != nil {
		return nil, err
	}
	return a.biliClient.FetchSiteVideos(a.ctx, keyword, cursor)
}

// Logout 退出登录
func (a *App) Logout() error {
	return a.biliClient.ClearCookies()
}

// SaveRawCookie 用户手动保存 Cookie
func (a *App) SaveRawCookie(cookieStr string) error {
	return a.biliClient.ParseAndSaveRawCookie(cookieStr)
}

// CheckFFmpeg 检查音视频合成引擎状态 (纯 Go 原生复用引擎，零外部依赖)
func (a *App) CheckFFmpeg() (map[string]any, error) {
	return map[string]any{
		"ready":   true,
		"path":    "纯 Go 原生复用引擎 (零外部依赖)",
		"info":    "Pure Go Built-in Muxer (fMP4 / MP4 / FLAC)",
		"error":   "",
		"autoDir": a.cfgMgr.GetBinDir(),
	}, nil
}

// ReadClipboard 读取系统剪贴板内容
func (a *App) ReadClipboard() (string, error) {
	return wailsRuntime.ClipboardGetText(a.ctx)
}
