// Only simulate a web page consuming the public bridge; do not create a bridge or fake the App's auth state.
export const rewardsWebsiteFixture = `<!doctype html>
<html><head><meta charset="utf-8"><title>Rewards bridge fixture</title>
<style>body{margin:0;font-family:sans-serif}main{min-height:2400px;padding:24px;box-sizing:border-box}html[data-theme="dark"]{background:#151515;color:white}</style>
</head><body><main data-embedded="app" data-app-auth="pending"><h1>Rewards bridge fixture</h1><p>Isolated protocol consumer, not production rewards data.</p></main>
<script>
function sync() {
  const bridge = window.forgeBridge;
  if (!bridge) return;
  const root = document.querySelector('main');
  const theme = bridge.getTheme() === 'zai-dark' ? 'dark' : 'light';
  root.dataset.theme = theme;
  document.documentElement.dataset.theme = theme;
  root.dataset.appAuth = bridge.getAuthState()?.status || 'pending';
  const lang = bridge.getLang();
  if (lang) {
    const url = new URL(location.href);
    url.pathname = '/' + (lang === 'zh-CN' ? 'cn' : 'en') + '/rewards';
    history.replaceState(null, '', url);
  }
}
window.addEventListener('forge-rewards-context', sync);
sync();
</script></body></html>`;
