"""Exercise the real HTTP app and WebGL viewer against disposable data."""
import os
import tempfile
import threading
from playwright.sync_api import sync_playwright


def exercise(browser, url):
    errors = []
    context = browser.new_context(base_url=url)
    context.on('weberror', lambda event: errors.append(str(event.error)))
    api = context.request
    headers = {'X-Concepts-Action': '1', 'X-Filename': 'Test.concepts'}

    def upload(x):
        response = api.post('/api/notes', headers=headers, data=drawing(x))
        assert response.status == 201, response.text()
        return response.json()['url']

    note = upload(10)
    pages = [context.new_page(), context.new_page()]
    for page in pages:
        page.set_default_timeout(8000)
        page.on('pageerror', lambda error: print(error.stack))
        page.goto(note)
        page.wait_for_selector('#c.ready')
        assert page.evaluate('window.__viewer.instanceCount() > 0')
        for panel in ['bSections', 'bFocus', 'bTime']:
            page.click('#' + panel)
            page.click('#' + panel)
        page.click('#pick')
        page.click('[data-tool=pen]')
    for i, page in enumerate(pages):
        with page.expect_response(lambda r: r.request.method == 'PUT') as response:
            page.mouse.move(350, 240 + 60 * i)
            page.mouse.down()
            page.mouse.move(520, 380, steps=8)
            page.mouse.up()
        assert response.value.ok, response.value.text()
    assert len(api.get(note + 'edits.json').json()['ink']) == 2
    assert upload(20) == note
    assert api.get(note + 'edits.json').json() == {}
    page = pages[0]
    page.goto('/')
    page.wait_for_selector('#list a')
    assert not page.locator('[href="/palette.png"]').count()
    page.click('[href="/archive/"]')
    page.click('#list a')
    page.wait_for_selector('#c.ready')
    assert page.evaluate('window.__viewer.state().ink') == 2
    page.keyboard.press('e')
    assert not page.is_visible('#pick') and not page.is_visible('#edit')
    assert not errors, errors
    print('Browser passed: two editors, replacement, archive and read-only replay.')


with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    os.environ.update(DATA_DIR=tmp, SHOW_PALETTE='0')
    import server
    from test_viewer import drawing
    server.initialize()
    server.Handler.log_message = lambda *args: None
    with server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler) as http:
        threading.Thread(target=http.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM'), args=['--enable-unsafe-swiftshader'])
        try:
            exercise(browser, 'http://127.0.0.1:%s' % http.server_port)
        finally:
            browser.close()
            http.shutdown()
