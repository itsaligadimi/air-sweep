"""Headless smoke test: python3 tests/smoke.py [--fake]  (needs `pip install playwright` + chromium).
Serves the repo, loads the page, checks for console errors, then drives the mouse fallback
and waits for the playhead to play the drawn lines. --fake adds a fake camera so the
hand-tracking model load is exercised too."""
import http.server, threading, sys, functools
from playwright.sync_api import sync_playwright

PORT = 8767
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory='.')
handler.log_message = lambda *a: None
srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
fake_cam = '--fake' in sys.argv
errors = []
with sync_playwright() as p:
    args = ['--autoplay-policy=no-user-gesture-required']
    if fake_cam:
        args += ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    b = p.chromium.launch(args=args)
    ctx = b.new_context(viewport={'width': 1280, 'height': 720}, permissions=['camera'] if fake_cam else [])
    page = ctx.new_page()
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(f'http://127.0.0.1:{PORT}/index.html')
    page.wait_for_timeout(500)
    assert not errors, errors
    print('load: no console errors')
    page.click('#startBtn')
    page.wait_for_timeout(8000 if fake_cam else 1500)
    print('status:', page.inner_text('#status') or '(empty)')
    print('tracker loaded:', page.evaluate('!!window.airSweep.tracker.landmarker'), page.evaluate('window.airSweep.tracker.delegate'))
    page.evaluate('window.airSweep.setTempo(120)')  # 2 s loop so the test is quick
    # A freehand wave, plus a Shift-straight diagonal.
    page.mouse.move(150, 400); page.mouse.down()
    for i in range(0, 60):
        page.mouse.move(150 + i * 14, 400 + 120 * ((i % 20) / 10 - 1) * (1 if i % 40 < 20 else -1), steps=1)
    page.mouse.up()
    page.keyboard.down('Shift'); page.mouse.move(300, 600); page.mouse.down(); page.mouse.move(1000, 150, steps=6); page.mouse.up(); page.keyboard.up('Shift')
    print('lines:', page.evaluate('window.airSweep.store.lines.length'))
    page.mouse.move(640, 20)
    page.wait_for_timeout(2600)  # > one full 2 s sweep
    notes = page.evaluate('window.airSweep.stats.notes')
    print('notes played in one sweep:', notes, 'audio:', page.evaluate('window.airSweep.audio.ctx && window.airSweep.audio.ctx.state'))
    assert notes >= 2, notes
    # Space pauses the playhead.
    page.keyboard.press('Space'); page.wait_for_timeout(100)
    p1 = page.evaluate('window.airSweep.pos'); page.wait_for_timeout(300)
    p2 = page.evaluate('window.airSweep.pos')
    print('paused (playhead still):', p1 == p2, '| button:', page.inner_text('#play').split()[0])
    assert p1 == p2
    page.keyboard.press('Space'); page.wait_for_timeout(200)
    assert page.evaluate('window.airSweep.pos') != p2
    # Double-click deletes the straight line (it passes through x=650,y=375).
    page.mouse.dblclick(650, 375)
    print('after dblclick delete:', page.evaluate('window.airSweep.store.lines.length'))
    page.keyboard.press('z'); print('after undo:', page.evaluate('window.airSweep.store.lines.length'))
    page.keyboard.press('c'); print('after clear:', page.evaluate('window.airSweep.store.lines.length'))
    assert not errors, errors
    print('errors during run:', errors)
    b.close()
