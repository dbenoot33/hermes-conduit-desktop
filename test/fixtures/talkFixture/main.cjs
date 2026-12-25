// The window Talk, it clicks' live test acts on, and nothing else: a field, a
// button and a tall page. Its title reports what happened (typed text, clicks,
// keys, scroll), so the test reads the result back through the driver.
const { app, BrowserWindow } = require('electron')

const page = `<!doctype html><meta charset="utf-8"><title>Talk fixture</title>
<style>body{font:14px system-ui;margin:20px}#tall{height:4000px;background:linear-gradient(#eee,#999)}</style>
<input id="q" aria-label="Search" autofocus placeholder="Search">
<button id="go" style="position:absolute;left:20px;top:60px;width:120px;height:40px">Find</button>
<div style="height:120px"></div><div id="tall"></div>
<script>
let clicks = 0, keys = 0
const q = document.getElementById('q')
const show = () => { document.title = 'Talk fixture | typed=' + q.value + ' | clicks=' + clicks + ' | keys=' + keys + ' | scrolled=' + (scrollY > 0) }
q.addEventListener('input', show)
document.getElementById('go').addEventListener('click', () => { clicks++; show() })
addEventListener('keydown', e => { if (e.metaKey) { keys++; show() } })
addEventListener('scroll', show)
show()
</script>`

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 600, height: 500, x: 140, y: 140, title: 'Talk fixture' })
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page))
})
app.on('window-all-closed', () => app.quit())
