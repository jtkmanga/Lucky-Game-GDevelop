"""Loopback Chromium acceptance of the pinned v12 missed-win message contract."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import subprocess
import shutil

from aiohttp import web
from playwright.async_api import async_playwright

ROOT = Path(os.environ["PINNED_V12_RUNTIME"]).resolve()
PAGE = ROOT / "backend/railway/public/index.html"
PIN = "9efaff4bb75161fdce6401656531f3599ec7faa8fcac00ae2712445ded5bf5b9"
ROOM = "00000000-0000-4000-8000-000000000041"


def snapshots():
    assert hashlib.sha256(PAGE.read_bytes()).hexdigest() == PIN
    js = """const rules=require('./backend/railway/multi-board-rules.cjs');
    const before=rules.create(['Player A','Player B','Player C','Player D'],'free',()=>0,2);
    before.players[0].pos=99;
    const after=structuredClone(before),outcome=rules.turn(after,2,()=>0);
    console.log(JSON.stringify({before,after,outcome}));"""
    return json.loads(subprocess.check_output(["node", "-e", js], cwd=ROOT))


async def run():
    fixture = snapshots()
    joins = asyncio.Queue()
    errors = []
    app = web.Application()

    async def page_handler(_request):
        return web.FileResponse(PAGE)

    async def config(_request):
        return web.json_response(dict(url="fixture", publishableKey="fixture"))

    async def websocket(request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        async for raw in ws:
            message = json.loads(raw.data)
            if message.get("type") == "join":
                await joins.put((ws, message))
            else:
                errors.append("unexpected browser command: " + str(message.get("type")))
        return ws

    app.add_routes([web.get("/", page_handler), web.get("/ws", websocket),
                    web.get("/api/supabase-config", config)])
    runner = web.AppRunner(app, shutdown_timeout=1)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    origin = "http://127.0.0.1:" + str(runner.addresses[0][1])

    async def packet(ws, revision, kind):
        finished = revision == 42
        event = dict(type=kind)
        if kind == "roll":
            event.update(actor=0, dice=2, outcome=fixture["outcome"])
        await ws.send_json(dict(type="state", roomId=ROOM, revision=revision, seat=0,
                                game=fixture["after" if finished else "before"], event=event,
                                deadline=None if finished else 4102444800000))

    try:
        async with async_playwright() as pw:
            binary = os.environ.get("CHROMIUM_BIN")
            if not binary and Path(pw.chromium.executable_path).is_file():
                binary = pw.chromium.executable_path
            if not binary and Path("/usr/lib/chromium/chromium").is_file():
                binary = shutil.which("chromium")
            browser = await pw.chromium.launch(executable_path=binary)
            async with browser:
                for kind in ("roll", "terminal", "resume"):
                    context = await browser.new_context(is_mobile=True,
                                                        viewport=dict(width=390, height=844))
                    async with context:
                        async def route(req):
                            if req.request.url.startswith(origin + "/"):
                                await req.continue_()
                            elif req.request.url.endswith("/supabase.min.js"):
                                await req.fulfill(body="window.supabase={createClient:()=>({})}")
                            else:
                                await req.abort()

                        await context.route("**/*", route)
                        p = await context.new_page()
                        p.set_default_timeout(5000)
                        p.on("pageerror", lambda err: errors.append(str(err)))
                        await p.goto(origin)
                        await p.evaluate("""() => {
                            window.luckySessionUid = 'fixture-user';
                            window.luckyGetAccessToken = async () => 'fixture-token';
                        }""")
                        await p.locator("#matchButton").dispatch_event("click")
                        old, initial = await asyncio.wait_for(joins.get(), 5)
                        assert initial["type"] == "join" and "resumeRoomId" not in initial
                        await packet(old, 41, "start")
                        await p.wait_for_function("localGame?.players[0].pos===99 && !localGame.over")
                        await p.evaluate("window.oldFixtureSocket = onlineSocket")
                        await p.locator("#matchButton").dispatch_event("click")
                        assert await p.evaluate("onlineSocket===oldFixtureSocket && !localGame.over")
                        assert joins.empty()

                        await old.close(code=1013)
                        await p.wait_for_function("luckyResumeTarget?.id === " + json.dumps(ROOM))
                        await p.locator("#matchButton").dispatch_event("click")
                        replacement, resume = await asyncio.wait_for(joins.get(), 5)
                        assert resume["resumeRoomId"] == ROOM and resume["mode"] == "free"
                        await p.evaluate("""game=>oldFixtureSocket.dispatchEvent(new MessageEvent('message',{
                            data:JSON.stringify({type:'state',roomId:'wrong-old-room',seat:0,
                                revision:500,game,event:{type:'resume'}})
                        }))""", fixture["after"])
                        assert await p.evaluate("luckyResumeTarget?.id && !localGame")
                        await packet(replacement, 42, kind)

                        if kind != "resume":
                            await p.wait_for_function("!onlineSocket && !localGame && !luckyResumeRun")
                            assert await p.locator("#gameResultOverlay").is_hidden()
                        else:
                            await p.wait_for_function("""localGame?.over && localGame.players[0].score===10 &&
                                localGame.players[0].pos===100 && !luckyResumeRun && !luckyResumeTarget""")
                            assert await p.locator("#gameResultOverlay").is_visible()
                            assert "+10" in await p.locator("#resultMessage").inner_text()
                            assert await p.locator("#rollDice").is_disabled()
                            await p.locator("#resultClose").click()
                            await p.evaluate("navigate('lobby')")
                            await p.locator("#matchButton").click()
                            fresh, rematch = await asyncio.wait_for(joins.get(), 5)
                            assert fresh is not replacement
                            assert rematch["type"] == "join" and "resumeRoomId" not in rematch
                            assert joins.empty()
                        assert not errors, errors
                        print(f"PASS pinned v12 result tag={kind}", flush=True)
    finally:
        await runner.cleanup()


if __name__ == "__main__":
    asyncio.run(run())
