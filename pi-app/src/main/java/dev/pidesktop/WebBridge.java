package dev.pidesktop;

import android.webkit.JavascriptInterface;

/**
 * Bridge 契约的顶层镜像：140 个方法签名与 MainActivity.Bridge 一一对应。
 * 方法体暂时委托给宿主内的 Bridge；迁移实现时可以逐个搬过来而不改 JS 侧契约。
 */
final class WebBridge {
    private final MainActivity.Bridge delegate;

    WebBridge(MainActivity.Bridge delegate) { this.delegate = delegate; }

    @JavascriptInterface
    public void dockSelected(int index) {
        delegate.dockSelected(index);
    }

    @JavascriptInterface
    public void dockVisible(boolean visible) {
        delegate.dockVisible(visible);
    }

    @JavascriptInterface
    public void dockVisibleNow(boolean visible) {
        delegate.dockVisibleNow(visible);
    }

    @JavascriptInterface
    public void dockRefresh() {
        delegate.dockRefresh();
    }

    @JavascriptInterface
    public void dockGlass(boolean on) {
        delegate.dockGlass(on);
    }

    @JavascriptInterface
    public void dockBlur(boolean on) {
        delegate.dockBlur(on);
    }

    @JavascriptInterface
    public void dockFloat(boolean on) {
        delegate.dockFloat(on);
    }

    @JavascriptInterface
    public void dockTheme(boolean dark) {
        delegate.dockTheme(dark);
    }

    @JavascriptInterface
    public void setDefaultModel(String provider, String modelId) {
        delegate.setDefaultModel(provider, modelId);
    }

    @JavascriptInterface
    public void setDockAccent(String color) {
        delegate.setDockAccent(color);
    }

    @JavascriptInterface
    public void notifyDone(String title, String text) {
        delegate.notifyDone(title, text);
    }

    @JavascriptInterface
    public void requestNotifPermission() {
        delegate.requestNotifPermission();
    }

    @JavascriptInterface
    public void setPredictiveBack(boolean on) {
        delegate.setPredictiveBack(on);
    }

    @JavascriptInterface
    public void pageBg(String color) {
        delegate.pageBg(color);
    }

    @JavascriptInterface
    public void composerRect(double l, double t, double w, double h, double r, boolean vis) {
        delegate.composerRect(l, t, w, h, r, vis);
    }

    @JavascriptInterface
    public void composerRefresh() {
        delegate.composerRefresh();
    }

    @JavascriptInterface
    public String glassGet() {
        return delegate.glassGet();
    }

    @JavascriptInterface
    public void glassApply(String json) {
        delegate.glassApply(json);
    }

    @JavascriptInterface
    public void glassSave() {
        delegate.glassSave();
    }

    @JavascriptInterface
    public void glassRevert() {
        delegate.glassRevert();
    }

    @JavascriptInterface
    public void glassReset() {
        delegate.glassReset();
    }

    @JavascriptInterface
    public void glassPreset(String name) {
        delegate.glassPreset(name);
    }

    @JavascriptInterface
    public boolean nativeDockEnabled() {
        return delegate.nativeDockEnabled();
    }

    @JavascriptInterface
    public void ready(int cols, int rows) {
        delegate.ready(cols, rows);
    }

    @JavascriptInterface
    public void startOAuth(String provider) {
        delegate.startOAuth(provider);
    }

    @JavascriptInterface
    public void authInput(String text) {
        delegate.authInput(text);
    }

    @JavascriptInterface
    public void authCancel() {
        delegate.authCancel();
    }

    @JavascriptInterface
    public String saveApiKey(String provider, String key) {
        return delegate.saveApiKey(provider, key);
    }

    @JavascriptInterface
    public String listSessions() {
        return delegate.listSessions();
    }

    @JavascriptInterface
    public String renameSession(String path, String name) {
        return delegate.renameSession(path, name);
    }

    @JavascriptInterface
    public String shareSession(String path) {
        return delegate.shareSession(path);
    }

    @JavascriptInterface
    public String deleteSession(String path) {
        return delegate.deleteSession(path);
    }

    @JavascriptInterface
    public String listFiles(String rel) {
        return delegate.listFiles(rel);
    }

    @JavascriptInterface
    public String mediaUrl(String rel) {
        return delegate.mediaUrl(rel);
    }

    @JavascriptInterface
    public String prepareImage(String rel, int maxPx) {
        return delegate.prepareImage(rel, maxPx);
    }

    @JavascriptInterface
    public String mediaInfo(String rel) {
        return delegate.mediaInfo(rel);
    }

    @JavascriptInterface
    public String videoFrames(String rel, int count, int maxPx) {
        return delegate.videoFrames(rel, count, maxPx);
    }

    @JavascriptInterface
    public String imageThumb(String rel, int maxPx) {
        return delegate.imageThumb(rel, maxPx);
    }

    @JavascriptInterface
    public String resolveFile(String raw) {
        return delegate.resolveFile(raw);
    }

    @JavascriptInterface
    public boolean cancelSubagent(String runId, int index) {
        return delegate.cancelSubagent(runId, index);
    }

    @JavascriptInterface
    public String pdfInfo(String rel) {
        return delegate.pdfInfo(rel);
    }

    @JavascriptInterface
    public String pdfPage(String rel, int index, int maxPx) {
        return delegate.pdfPage(rel, index, maxPx);
    }

    @JavascriptInterface
    public String listArchive(String rel) {
        return delegate.listArchive(rel);
    }

    @JavascriptInterface
    public String extractArchive(String rel, String destRel) {
        return delegate.extractArchive(rel, destRel);
    }

    @JavascriptInterface
    public String readFile(String rel) {
        return delegate.readFile(rel);
    }

    @JavascriptInterface
    public String mkdir(String rel) {
        return delegate.mkdir(rel);
    }

    @JavascriptInterface
    public boolean fileExists(String rel) {
        return delegate.fileExists(rel);
    }

    @JavascriptInterface
    public String deleteFile(String rel) {
        return delegate.deleteFile(rel);
    }

    @JavascriptInterface
    public String shareFile(String rel) {
        return delegate.shareFile(rel);
    }

    @JavascriptInterface
    public String installApk(String rel) {
        return delegate.installApk(rel);
    }

    @JavascriptInterface
    public String saveFile(String rel, String text) {
        return delegate.saveFile(rel, text);
    }

    @JavascriptInterface
    public String saveCustomProvider(String id, String name, String baseUrl, String api, String key, String modelsCsv, int contextWindow) {
        return delegate.saveCustomProvider(id, name, baseUrl, api, key, modelsCsv, contextWindow);
    }

    @JavascriptInterface
    public void openOAuth(String url) {
        delegate.openOAuth(url);
    }

    @JavascriptInterface
    public void startRpc() {
        delegate.startRpc();
    }

    @JavascriptInterface
    public void restartRpc() {
        delegate.restartRpc();
    }

    @JavascriptInterface
    public void startRpcSlot(int slot) {
        delegate.startRpcSlot(slot);
    }

    @JavascriptInterface
    public void restartRpcSlot(int slot) {
        delegate.restartRpcSlot(slot);
    }

    @JavascriptInterface
    public void stopRpcSlot(int slot) {
        delegate.stopRpcSlot(slot);
    }

    @JavascriptInterface
    public int getParallelSlots() {
        return delegate.getParallelSlots();
    }

    @JavascriptInterface
    public int setParallelSlots(int n) {
        return delegate.setParallelSlots(n);
    }

    @JavascriptInterface
    public void startTty(int cols, int rows) {
        delegate.startTty(cols, rows);
    }

    @JavascriptInterface
    public void startVoice() {
        delegate.startVoice();
    }

    @JavascriptInterface
    public void stopVoice() {
        delegate.stopVoice();
    }

    @JavascriptInterface
    public void captureScreen() {
        delegate.captureScreen();
    }

    @JavascriptInterface
    public void pickAttachment() {
        delegate.pickAttachment();
    }

    @JavascriptInterface
    public void workStatus(String text) {
        delegate.workStatus(text);
    }

    @JavascriptInterface
    public void setAwake(boolean on) {
        delegate.setAwake(on);
    }

    @JavascriptInterface
    public void speak(String text) {
        delegate.speak(text);
    }

    @JavascriptInterface
    public void stopSpeak() {
        delegate.stopSpeak();
    }

    @JavascriptInterface
    public String takeSharedText() {
        return delegate.takeSharedText();
    }

    @JavascriptInterface
    public boolean takeSharedIsNew() {
        return delegate.takeSharedIsNew();
    }

    @JavascriptInterface
    public void shareText(String text) {
        delegate.shareText(text);
    }

    @JavascriptInterface
    public void takePhoto() {
        delegate.takePhoto();
    }

    @JavascriptInterface
    public String getPiSettings() {
        return delegate.getPiSettings();
    }

    @JavascriptInterface
    public boolean setPiPref(String key, String value) {
        return delegate.setPiPref(key, value);
    }

    @JavascriptInterface
    public boolean getApproveTools() {
        return delegate.getApproveTools();
    }

    @JavascriptInterface
    public boolean getPermissionDeny() {
        return delegate.getPermissionDeny();
    }

    @JavascriptInterface
    public void setSchedules(String json) {
        delegate.setSchedules(json);
    }

    @JavascriptInterface
    public void setApproveTools(boolean on) {
        delegate.setApproveTools(on);
    }

    @JavascriptInterface
    public void setThemeChrome(boolean light) {
        delegate.setThemeChrome(light);
    }

    @JavascriptInterface
    public void startShell(int cols, int rows) {
        delegate.startShell(cols, rows);
    }

    @JavascriptInterface
    public void rpcSend(String json) {
        delegate.rpcSend(json);
    }

    @JavascriptInterface
    public void rpcSendTo(int slot, String json) {
        delegate.rpcSendTo(slot, json);
    }

    @JavascriptInterface
    public void stopRpc() {
        delegate.stopRpc();
    }

    @JavascriptInterface
    public String listRecentFiles() {
        return delegate.listRecentFiles();
    }

    @JavascriptInterface
    public String searchSessions(String query) {
        return delegate.searchSessions(query);
    }

    @JavascriptInterface
    public String writePiSkill(String id, String content) {
        return delegate.writePiSkill(id, content);
    }

    @JavascriptInterface
    public String storageStats() {
        return delegate.storageStats();
    }

    @JavascriptInterface
    public String exportBackup() {
        return delegate.exportBackup();
    }

    @JavascriptInterface
    public String cleanStorage(String kind) {
        return delegate.cleanStorage(kind);
    }

    @JavascriptInterface
    public String usageHistory(int daysIn) {
        return delegate.usageHistory(daysIn);
    }

    @JavascriptInterface
    public String listPiExtensions() {
        return delegate.listPiExtensions();
    }

    @JavascriptInterface
    public boolean mcpList() {
        return delegate.mcpList();
    }

    @JavascriptInterface
    public String mcpSaveServer(String name, String json) {
        return delegate.mcpSaveServer(name, json);
    }

    @JavascriptInterface
    public String mcpPatchServer(String name, String json) {
        return delegate.mcpPatchServer(name, json);
    }

    @JavascriptInterface
    public String mcpDeleteServer(String name) {
        return delegate.mcpDeleteServer(name);
    }

    @JavascriptInterface
    public boolean mcpLoginStart(String name) {
        return delegate.mcpLoginStart(name);
    }

    @JavascriptInterface
    public void mcpLoginInput(String text) {
        delegate.mcpLoginInput(text);
    }

    @JavascriptInterface
    public void mcpLoginCancel() {
        delegate.mcpLoginCancel();
    }

    @JavascriptInterface
    public String mcpLogTail(int lines) {
        return delegate.mcpLogTail(lines);
    }

    @JavascriptInterface
    public String listPiSkills() {
        return delegate.listPiSkills();
    }

    @JavascriptInterface
    public String readPiSkill(String id) {
        return delegate.readPiSkill(id);
    }

    @JavascriptInterface
    public String deletePiSkill(String id) {
        return delegate.deletePiSkill(id);
    }

    @JavascriptInterface
    public String getAgentSettings() {
        return delegate.getAgentSettings();
    }

    @JavascriptInterface
    public String saveAgentSettings(String json) {
        return delegate.saveAgentSettings(json);
    }

    @JavascriptInterface
    public String importFile(String name, String b64) {
        return delegate.importFile(name, b64);
    }

    @JavascriptInterface
    public String addBookmark(String role, String text, String session) {
        return delegate.addBookmark(role, text, session);
    }

    @JavascriptInterface
    public String listBookmarks() {
        return delegate.listBookmarks();
    }

    @JavascriptInterface
    public String deleteBookmark(String id) {
        return delegate.deleteBookmark(id);
    }

    @JavascriptInterface
    public String readPiConfig(String name) {
        return delegate.readPiConfig(name);
    }

    @JavascriptInterface
    public String savePiConfig(String name, String content) {
        return delegate.savePiConfig(name, content);
    }

    @JavascriptInterface
    public String listCustomProviders() {
        return delegate.listCustomProviders();
    }

    @JavascriptInterface
    public String deleteCustomProvider(String id) {
        return delegate.deleteCustomProvider(id);
    }

    @JavascriptInterface
    public String listAuthProviders() {
        return delegate.listAuthProviders();
    }

    @JavascriptInterface
    public String clearAuthProvider(String id) {
        return delegate.clearAuthProvider(id);
    }

    @JavascriptInterface
    public String saveCustomProviderEx(String json) {
        return delegate.saveCustomProviderEx(json);
    }

    @JavascriptInterface
    public String clearCustomProviderKey(String id) {
        return delegate.clearCustomProviderKey(id);
    }

    @JavascriptInterface
    public String testProviderJson(String json) {
        return delegate.testProviderJson(json);
    }

    @JavascriptInterface
    public String fetchProviderModels(String json) {
        return delegate.fetchProviderModels(json);
    }

    @JavascriptInterface
    public String appInfo() {
        return delegate.appInfo();
    }

    @JavascriptInterface
    public String checkUpdate() {
        return delegate.checkUpdate();
    }

    @JavascriptInterface
    public void checkUpdateAsync() {
        delegate.checkUpdateAsync();
    }

    @JavascriptInterface
    public void downloadUpdateAsync(String url, String name) {
        delegate.downloadUpdateAsync(url, name);
    }

    @JavascriptInterface
    public String downloadUpdate(String url, String name) {
        return delegate.downloadUpdate(url, name);
    }

    @JavascriptInterface
    public String versionName() {
        return delegate.versionName();
    }

    @JavascriptInterface
    public boolean authConfigured() {
        return delegate.authConfigured();
    }

    @JavascriptInterface
    public boolean needsOnboarding() {
        return delegate.needsOnboarding();
    }

    @JavascriptInterface
    public void completeOnboarding() {
        delegate.completeOnboarding();
    }

    @JavascriptInterface
    public boolean isIgnoringBatteryOptimizations() {
        return delegate.isIgnoringBatteryOptimizations();
    }

    @JavascriptInterface
    public boolean requestIgnoreBatteryOptimizations() {
        return delegate.requestIgnoreBatteryOptimizations();
    }

    @JavascriptInterface
    public boolean openAppSettings() {
        return delegate.openAppSettings();
    }

    @JavascriptInterface
    public String workspacePath() {
        return delegate.workspacePath();
    }

    @JavascriptInterface
    public String listProjects() {
        return delegate.listProjects();
    }

    @JavascriptInterface
    public String selectProject(String rel) {
        return delegate.selectProject(rel);
    }

    @JavascriptInterface
    public void send(String b64) {
        delegate.send(b64);
    }

    @JavascriptInterface
    public void resize(int cols, int rows) {
        delegate.resize(cols, rows);
    }

    @JavascriptInterface
    public void action(String a) {
        delegate.action(a);
    }

    @JavascriptInterface
    public void copyText(String text) {
        delegate.copyText(text);
    }

    @JavascriptInterface
    public void openUrl(String url) {
        delegate.openUrl(url);
    }

    @JavascriptInterface
    public void copyLog(String text) {
        delegate.copyLog(text);
    }

}
