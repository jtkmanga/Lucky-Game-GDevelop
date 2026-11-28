# UI v12: Android touch acceptance (loopback only)

29 พ.ย. 2026 (Asia/Bangkok). Pinned app `ac871876e45b3885de3ee8f6719e414c5073c5b8`, generated v12 HTML SHA-256 `d63ea39bc1db1796fe3f9cf268886df0f93e7ac122be1068d0c1f754dbe38975`. No UI or backend source change.

## Evidence

Playwright Python 1.62.0, Chromium Headless Shell 149.0.7827.0. Used the Playwright Pixel 7 profile and a narrow portrait variant. These are local emulations; [device emulation](https://playwright.dev/python/docs/emulation) is not a physical Android test. Each action used unforced [locator.tap()](https://playwright.dev/python/docs/actionability); the document recorded trusted touch-end events. Auth was a stub of the browser SDK, the WebSocket fixture ran on loopback, and all other external requests were blocked. No Google account, Railway, hosted Supabase or Codespaces was used.

| Profile | Map | Result |
| --- | --- | --- |
| Pixel 7, 412×839 CSS px | 1 | PASS: six trusted touches, queue and cancel, visible board, offline→manual resume, one roll command and one displayed state advance |
| Android portrait, 320×640 CSS px | 2 | PASS: same six trusted touches and checks |
| Android portrait, 320×640 CSS px, ACK held | 2 | Two trusted roll taps sent **two** commands before state arrived. Fixture returned one state; UI disabled roll when turn passed. This is a client transport observation, not a backend acceptance or security failure. |

Both normal cases verified the original room and seat 0, and that the timer uses the original authoritative deadline after reconnect. Chromium network emulation did not break an existing WebSocket, so the harness explicitly closed the fixture transport while offline; do not describe this as an Android radio or background-resume pass. Queue and roll did not use DOM event injection or forced taps.

To check the pre-ACK repeat against the real server boundary, ran the single existing `qa/p5-relay-d15/sync.test.cjs` case matching `all four seats roll once` through packaged Node workers and PostgreSQL 17.12 on loopback, with synthetic identity. **1/1 passed**: two commands for one remote seat produced only the single expected receipt, all four revisions synchronized, and a fifth revision worked after owner failover. This evidence is a separate server-side run; the browser fixture does not itself prove database scoring. Do not prioritize a speculative UI change over the hosted diagnostic. If deduplication at the UI is considered later, keep server-side checks, and test losing an acknowledgement so a button does not stay disabled indefinitely.

Physical Android, natural transport loss, background/foreground and Google OAuth were not run. No change to the previously recorded 55% launch readiness. No hosted writes, deployment or new project testing charges.

## Repeat locally

Build the exact base with `python3 tools/prepare_railway_secure.py`. Save the script below as `mobile_touch.py`. Use an installed Chromium/headless-shell matching Playwright where possible, or set `CHROMIUM_LAB_BIN` to a verified local Chromium binary. With Python `aiohttp`, `playwright` and Node available, run `SOURCE_ROOT=/path/to/exact-base python3 mobile_touch.py`. The harness starts disposable HTTP/WebSocket loopback servers only. Never point it at a hosted URL or use real player sessions. For the focused relay case, reuse its local runner and add `--test-name-pattern="all four seats roll once"` to its Node test command.

```python
"""Loopback-only mobile UI acceptance against unmodified packaged v12."""
import asyncio
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path

from aiohttp import web
from playwright.async_api import async_playwright, expect

ROOT = Path(os.environ["SOURCE_ROOT"]).resolve()
PAGE = ROOT / "railway-runtime/backend/railway/public/index.html"
EXPECTED_UI = "d63ea39bc1db1796fe3f9cf268886df0f93e7ac122be1068d0c1f754dbe38975"
UID = "00000000-0000-4000-8000-000000000001"
ROOM = "mobile-local-room"
TOKEN = "synthetic-mobile-test-token"
FIXTURE_JS = """
window.supabase = {createClient:()=>({auth:{
  getSession: async()=>({data:{session:{user:{id:'$UID'},access_token:'$TOKEN'}}}),
  getUser: async()=>({data:{user:{id:'$UID',user_metadata:{name:'Mobile QA'}}}}),
  onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})
}})};
""".replace("$UID", UID).replace("$TOKEN", TOKEN)

def game_states(map_id):
    js = """const R=require('./backend/railway/multi-board-rules.cjs');
const game=R.create(['Mobile QA','B','C','D'],'free',()=>0.4,Number(process.argv[1]));
const initial=structuredClone(game);
const outcome=R.turn(game,2,()=>0.4);
console.log(JSON.stringify({initial,game,outcome}));"""
    return json.loads(subprocess.check_output(["node", "-e", js, str(map_id)], cwd=ROOT))

async def device_run(browser, name, profile, map_id, delayed_ack=False):
    fixture = game_states(map_id)
    records, sockets, errors = [], [], []
    room_requested = committed = False
    deadline = 0
    fresh_joins = 0
    duplicate_arrived = asyncio.Event()
    async def commit_fixture(ws):
        nonlocal committed
        assert room_requested and not committed
        committed = True
        await ws.send_json(dict(type="state", roomId=ROOM, seat=0, revision=1,
            deadline=int(time.time() * 1000) + 20000, game=fixture["game"],
            event=dict(type="roll", actor=0, dice=2, outcome=fixture["outcome"])))
    async def handle_ws(request):
        nonlocal room_requested, deadline, fresh_joins
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        sockets.append(ws)
        async for raw in ws:
            msg = json.loads(raw.data)
            kind = msg["type"]
            assert kind in ("join", "cancel", "roll")
            records.append(msg)
            if kind == "join":
                assert msg["accessToken"] == TOKEN and msg["mode"] == "free"
                if msg.get("resumeRoomId"):
                    assert room_requested and msg["resumeRoomId"] == ROOM
                    await ws.send_json(dict(type="state", roomId=ROOM, seat=0, revision=0,
                        deadline=deadline, game=fixture["initial"], event={"type":"resume"}))
                else:
                    fresh_joins += 1
                    if fresh_joins == 1:
                        await ws.send_json(dict(type="waiting", joined=1, needed=4, mode="free"))
                    else:
                        assert fresh_joins == 2
                        deadline = int(time.time() * 1000) + 20000
                        room_requested = True
                        await ws.send_json(dict(type="state", roomId=ROOM, seat=0, revision=0,
                            deadline=deadline, game=fixture["initial"], event={"type":"start"}))
            elif kind == "cancel":
                await ws.send_json(dict(type="cancelled"))
            else:
                if delayed_ack:
                    if sum(r["type"] == "roll" for r in records)==2:
                        duplicate_arrived.set()
                else:
                    await commit_fixture(ws)
        return ws
    async def index(_):
        return web.FileResponse(PAGE)
    async def config(_):
        return web.json_response({"url":"fixture", "publishableKey":"fixture", "pilotTabIsolation":True})
    app = web.Application()
    app.add_routes([web.get("/", index),web.get("/ws",handle_ws),web.get("/api/supabase-config",config)])
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner,"127.0.0.1",0)
    await site.start()
    origin = f"http://127.0.0.1:{runner.addresses[0][1]}"
    context = await browser.new_context(**profile, locale="th-TH", timezone_id="Asia/Bangkok")
    async def route(rt):
        url = rt.request.url
        if url.startswith(origin + "/"):
            await rt.continue_()
        elif url == "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.48.1/dist/umd/supabase.min.js":
            await rt.fulfill(content_type="application/javascript", body=FIXTURE_JS)
        else:
            await rt.abort()
    await context.route("**/*",route)
    await context.add_init_script("""window.qaTrustedTouches=[];
       document.addEventListener('touchend', e=>{const id=e.target.closest('button')?.id;
        if(id && e.isTrusted) window.qaTrustedTouches.push(id);},true);""")
    page = await context.new_page()
    page.on("pageerror",lambda err:errors.append(str(err)))
    forced_transport = False
    try:
        await page.goto(origin, wait_until="domcontentloaded")
        assert await page.evaluate("navigator.maxTouchPoints>0 && screen.width<screen.height")
        await expect(page.get_by_text("✅ เข้าสู่ระบบ Google สำเร็จ")).to_be_visible(timeout=4000)
        await page.locator("#enterLobby").tap(timeout=4000)
        match = page.locator("#matchButton")
        await match.tap(timeout=4000)
        await expect(match).to_contain_text("กำลังรอผู้เล่น 1/4", timeout=4000)
        await match.tap(timeout=4000)
        await expect(match).to_contain_text("เริ่มจับคู่หาห้องออนไลน์",timeout=4000)
        assert [r["type"] for r in records] == ["join","cancel"]
        await match.tap(timeout=4000)
        board,roll = page.locator("#board.active"), page.locator("#rollDice")
        await expect(board).to_be_visible(timeout=4000)
        await expect(page.locator(".board-art")).to_be_visible(timeout=4000)
        await expect(page.locator(".board-art")).to_have_attribute("data-lucky-board-id",str(map_id))
        await expect(roll).to_be_visible()
        await expect(roll).to_be_enabled()
        await expect(page.locator("#roomStatus")).to_contain_text(ROOM)
        assert await page.evaluate("[onlineSeat,onlineDeadline]") == [0,deadline]
        await context.set_offline(True)
        await page.wait_for_function("!navigator.onLine", timeout=3000)
        # Chromium's network emulation may leave a pre-existing socket open.
        # In that case close the fixture transport explicitly while offline.
        await asyncio.sleep(.20)
        if not await match.is_visible():
            forced_transport = True
            await sockets[-1].close(code=1012,message=b"fixture network interruption")
        await expect(match).to_contain_text("เชื่อมต่อใหม่",timeout=4000)
        await expect(roll).to_be_disabled()
        await asyncio.sleep(.20)
        await context.set_offline(False)
        await page.wait_for_function("navigator.onLine", timeout=3000)
        await match.tap(timeout=4000)
        await expect(board).to_be_visible(timeout=4000)
        await expect(page.locator("#roomStatus")).to_contain_text(ROOM)
        await expect(roll).to_be_enabled(timeout=4000)
        assert await page.evaluate("[onlineSeat,onlineDeadline]") == [0,deadline]
        seconds = int(await page.locator("#turnSeconds").text_content())
        assert abs(seconds-max(0,(deadline-int(time.time()*1000)+999)//1000))<=1
        await roll.tap(timeout=4000)
        if delayed_ack:
            await roll.tap(timeout=4000)
            await asyncio.wait_for(duplicate_arrived.wait(),timeout=3)
            await commit_fixture(sockets[-1])
        await expect(page.locator("#lastRoll")).to_contain_text("ทอยได้ 2",timeout=4000)
        await expect(roll).to_be_disabled()
        assert int(await page.evaluate("localGame.current")) == 1
        assert [r["type"] for r in records] == ["join","cancel","join","join","roll"]+(["roll"] if delayed_ack else [])
        assert records[3].get("resumeRoomId") == ROOM and not errors, errors
        touches = await page.evaluate("window.qaTrustedTouches")
        assert touches == ["enterLobby","matchButton","matchButton","matchButton","matchButton","rollDice"]+(["rollDice"] if delayed_ack else []),touches
        print(json.dumps(dict(profile=name,viewport=profile["viewport"],map=map_id,
            trustedTouches=len(touches),outboundRollCommands=2 if delayed_ack else 1,
            fixtureStateAdvances=1,delayedAck=delayed_ack,manualResume=True,
            offlineTransportExplicitlyClosed=forced_transport),ensure_ascii=False),flush=True)
    finally:
        await context.close()
        await runner.cleanup()

async def main():
    assert hashlib.sha256(PAGE.read_bytes()).hexdigest()==EXPECTED_UI
    async with async_playwright() as pw:
        browser=await pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_LAB_BIN"), headless=True)
        try:
            print("browser",browser.version,flush=True)
            await device_run(browser,"Pixel 7",pw.devices["Pixel 7"],1)
            narrow={**pw.devices["Pixel 7"],"viewport":{"width":320,"height":640},"screen":{"width":320,"height":640}}
            await device_run(browser,"Android portrait 320px",narrow,2)
            await device_run(browser,"Android portrait 320px",narrow,2,delayed_ack=True)
        finally:
            await browser.close()

if __name__=="__main__":
    asyncio.run(main())
```
