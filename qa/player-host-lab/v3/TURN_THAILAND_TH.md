# Lucky Game Hybrid P2P: ลดหรือไม่ใช้ TURN สำหรับเครือข่ายมือถือไทย

**ข้อเลือก D15:** ให้ใช้ **STUN หาเส้นทางตรง + Railway WSS สำรองเฉพาะที่นั่งที่เชื่อม P2P ไม่ได้** เป็นค่าตั้งต้นของ QA. ไม่เปิด Cloudflare TURN เป็นค่าเริ่มต้น. เก็บ TURN เป็นทางเลือกส่งต่อ WebRTC สำหรับบางเครือข่ายเท่านั้น หลังการทดสอบภาคสนามมีหลักฐานว่าคุ้มและมีงบที่อนุมัติ. **ไม่ย้าย Workers, Durable Objects, DB, Auth หรือ authority ไป Cloudflare.** ระบบหลัก/คะแนน/สิทธิ์ยังอยู่ที่เดิม. [Checkpoint Hybrid V2](../v2/HYBRID_V2_TH.md) และ [ระบบเดิมเปรียบเทียบ](../../p5-hosted-sustained-readiness/HOSTED_COST_SCENARIOS_TH.md).

## สามทางเลือกและสิ่งที่ต้นทุนย้ายไป

| ทางเลือก | ข้อมูลและ CPU/RAM ฝั่งเกม | ความหน่วงและเสถียรภาพ |
|---|---|---|
| **STUN ฟรี / P2P ตรง** | STUN ช่วยหา candidate ไม่ได้ส่งต่อข้อมูลการเล่น. เทิร์นยังต้องผ่าน Railway เพื่อยืนยันผล; ส่ง receipt 107 B หลัง TLS ให้ผู้ทอยหนึ่งสำเนา แล้ว Host เป็นผู้กระจายผ่าน DataChannel. ยังมี Railway sockets/control plane/การลงคะแนนใน Supabase. ไม่มีค่า TURN. | เส้นทางตรงได้ไม่จำเป็นต้องอ้อม relay; latency ขึ้นกับ uplink/มือถือ Host. ถ้า NAT/CGNAT, firewall หรือ UDP ข้ามกันไม่ได้ STUN ไม่แก้เอง; ไม่มี fallback เท่ากับ peer บางคนเล่นไม่ครบ. ไม่ใช้ direct เมื่อผู้เล่นต้องการซ่อน IP จาก peer. |
| **STUN + Railway WSS สำรองรายที่นั่ง** | ค่า TURN เป็นศูนย์. เพิ่ม **107 B/ตา/ที่นั่ง** หลัง TLS เฉพาะผู้เล่นที่ใช้ WSS: รวม **107/214/321/428 B/ตา** สำหรับ 0/1/2/3 ที่นั่งเสริม. Railway มีงานคัดผู้รับและส่ง TLS เพิ่ม; sockets ยังเปิดในทุกแนวทาง. | ไม่รอ ICE ให้ timeout ทั้งห้อง; เลือกส่ง receipt เดิมให้ผู้เล่นที่ขาด. ไปได้เมื่อ HTTPS/WSS ถึง Railway แม้ UDP ไม่ผ่าน; อาจหน่วงเมื่อ TCP เสียแพ็กเก็ตและเมื่อย้ายค่าย/สถานีต้อง reconnect. |
| **Cloudflare Realtime TURN เฉพาะลิงก์ที่จำเป็น** | ถ้าเชื่อมผ่าน TURN สำเร็จ จะไม่ต้องส่ง WSS เพิ่มให้ที่นั่งนั้น (ยกเว้น repair). Relay ทำงานที่ Cloudflare, แต่ไม่ลด CPU/RAM ของ authority หรือกำจัด socket ควบคุม, และต้องมีบริการออก credential. ใน coturn แล็บเดิม **666 B/ตา ขาลงรวมทั้งห้อง** และ idle **130.2 B/s ต่อลิงก์**; ไม่ใช่ปริมาณบิล Cloudflare. | ใช้ WebRTC ต่อได้เมื่อ direct ไม่พร้อม; ระยะทางและโหลดโครงข่ายอาจทำให้เร็วหรือช้ากว่า WSS ขึ้นกับคู่เครือข่าย. มี UDP และ client→TURN TLS 443 ทางเลือก ([พอร์ต/เส้นทาง Cloudflare](https://developers.cloudflare.com/realtime/turn/)). ไม่รับประกันเส้นทางท้องถิ่นกรุงเทพหรือผลบนมือถือจริง. |

Cloudflare ระบุ STUN ใช้ฟรี และ TURN **1,000 GB/เดือนแรก** ก่อนคิด **$0.05/GB** เป็นโควตาร่วมกับ SFU; นับข้อมูลจาก relay ถึง TURN clients รวม overhead หลังยืนยันตัวตน ([ราคาและวิธีนับ](https://developers.cloudflare.com/realtime/turn/faq/)). ไม่ต้องเปิด SFU เพื่อใช้ relay แบบ standalone. เมื่อจ่ายราคาเต็มต่อ GB เท่ากับ Railway โดยประมาณ, การส่ง receipt WSS เพิ่ม 107 B/peer/turn เบากว่า relay ตามตัวอย่างนี้ (ก่อนรวมความหน่วง/keepalive) จึงไม่ควรจ่าย overage เพื่อเพียงส่ง event เกมเล็ก ๆ เว้นแต่หลักฐานภาคสนามและงบรองรับ. ตัวเลขขึ้นกับ **relay link-hours** ไม่ใช่แค่จำนวนคนที่ใช้ TURN และไม่ใช่เฉพาะไบต์ผลทอย.

## หลักฐานในแล็บ

- **Selective WSS:** [ผลทดสอบแยก process ของเซิร์ฟเวอร์](fanout.json), 25 ห้อง 100 sockets, 2,000 ตาต่อชุด ×8 = **16,000 ตา**. ได้ 107/214/321/428 B ต่อ turn ตามจำนวนผู้รับ ตรวจครบ 40,000 frames ไม่มี duplicate/ผิดห้อง. ขาขึ้น 36 B/ตาเท่าเดิม. ตัวรับจะไม่เพิ่มสำเนาของ actor หรือส่งให้ที่นั่งหลุด.
- เวลาประมวลผลเฉพาะ server รวม **37–235 ms ต่อ 2,000 ตา**, RSS **51–64 MB** ที่ 100 sockets, p95 loopback **1.2–9.0 ms**. รอบซ้ำไวต่อ warmup/การสลับลำดับ ไม่ใช้ช่วงนี้สรุปว่าแต่ละแนวต่าง CPU กี่เปอร์เซ็นต์หรือ WSS เร็วกว่าที่มือถือ. Bench ส่ง fixture 83 B ด้วย TLS จริง ไม่เดินกติกา/เซ็นผล/เขียน PG. V2 แยก authority logic **0.163 ms CPU/ตา, RSS ท้ายรอบ 154 MB** สำหรับ 2,500 room objects; ไม่ใช่ CPU/RAM ที่ 10,000 sockets. ค่าคอมพิวต์จริงบนมือถือ/ผู้ให้บริการ **ยังไม่วัด**.
- [หลักฐาน V2](../v2/HYBRID_V2_TH.md): หลัง Host หลุดจำลองลิงก์เสียเล่นต่อผ่าน WSS ~0.3s ในแล็บ (WSS อยู่บน loopback ปกติ); TURN rebind ยังไม่สำเร็จสองรอบ. สนับสนุนให้ WSS มาแทนการรอ ICE ไม่ใช่หลักฐานว่าประสบการณ์ภาคสนามจะเท่ากัน.
- [กติกาการกันวงเงิน TURN แบบ offline](turn-guard.mjs), [ทดสอบรวม 4/4](tests.tap): เมื่อฟีเจอร์ไม่อนุมัติ, ตัวเลขทั้งบัญชีไม่ครบ/เก่า, หรือยอดใช้ + ยอดจองเกินเพดาน ให้เลือก WSS. ยังไม่ใช่ระบบจองร่วมหลาย replicas หรือ spending cap ของ Cloudflare และไม่ได้ออก credential.

## งบรวม: แบบจำลอง ไม่ใช่ใบเรียกเก็บเงินจริง

ใช้ 720 ชม. 34 บาท/USD สมมติ, Free4 เต็มห้องทุกตา, 10s/ตา/ห้อง, **15%/30% ของลิงก์ส่งต่อและ link-hours เชื่อมตรงไม่ได้** เป็น sensitivity ไม่ใช่สัดส่วนมือถือไทยจริง. ใช้ตัววัด V2/V3, [อัตรา Railway](https://docs.railway.com/pricing/plans) สำหรับ container พร้อม Hobby ขั้นต่ำ $5 เพื่อเปรียบเทียบ (ไม่อัปเกรด), [ค่า TURN](https://developers.cloudflare.com/realtime/turn/faq/) และสมมติ [Supabase Free](https://supabase.com/docs/guides/platform/manage-your-usage/egress) = ฿0 เมื่อองค์กรมีโควตาและขนาด DB พอจริง. ไม่รวมภาษี, network control ที่ยังไม่ได้วัดบนโฮสต์, Supabase Auth/leaderboards/retention, HA หรือค่าแผนอื่น. [สูตร](model.py) · [sensitivity ทั้งชุด](model.json).

| สูงสุด 10K / ผู้เล่นเฉลี่ย | ลิงก์ตรงไม่ได้ | Direct ล้วน* | WSS สำรองรายที่นั่ง | TURN แบบกันโควตา 30% + WSS ส่วนเกิน |
|---|---:|---:|---:|---:|
| เฉลี่ย 2,500 | 15% | ฿190* | **฿204** | ฿191 (TURN 111 GB) |
| เฉลี่ย 2,500 | 30% | ฿190* | ฿217 | ฿193 (222 GB) |
| เต็ม 10,000 ตลอดเดือน | 15% | ฿394* | **฿447** | ฿399 (444 GB) |
| เต็ม 10,000 ตลอดเดือน | 30% | ฿394* | ฿500 | ฿424 (TURN จำกัดที่ 700 GB) |

\*Direct ล้วนตัดลิงก์ที่ต่อไม่ติดออก จึงไม่ถือว่าให้บริการครบหรือเป็นทางเลือกเปิดเกม. ที่ 10K peak/เฉลี่ย 2.5K แม้สำรอง WSS ครบทุกลิงก์ ประมาณ **฿279** ก่อนต้นทุนที่ไม่ทราบและทดสอบ capacity. ที่เต็ม 10K และ 100% relay โดยไม่จำกัด **~2,963 GB / ฿3,761** ตามโมเดล (รวมค่าบริการที่มีเงื่อนไข); ห้ามใช้เงื่อนไขนี้เป็นการอนุมัติจ่าย. แผนบางลงที่ยังไม่ได้วัดสามารถลดสมมติฐาน signaling/control จาก 47.52 เหลือ 15.12 GB/เดือนที่เต็ม 10K; ทางตรงอุดมคติกลายเป็น ~฿339, ที่หลุดตรง 15% WSS ~฿392 หรือ TURN ที่คุมเพดาน ~฿344. WSS จะอยู่ใต้ ฿350 ในแบบบางนี้ได้เมื่อลิงก์เสริมราว **ไม่เกิน 3%** ก่อนภาษี/ค่าเผื่อ. ผล ~฿344 ไม่ใช่หลักฐานว่าบรรลุเป้าจริง เพราะไม่มี margin เพียงพอ, ค่า Auth/DB ยังไม่รู้, และ RAM/CPU ที่ 10K sockets ยังไม่ได้ตรวจ.

CPU/RAM ที่ใช้ในแบบจำลองเมื่อเต็ม 10K คือ 0.10 vCPU เฉลี่ย และ 0.32 GB retained รวมค่าแรงสมมติ $5.20/เดือน; เมื่อเฉลี่ย 2.5K แต่สำรอง RAM เท่าเดิม CPU ~0.04 core รวม $4.00/เดือนก่อน floor และ egress. เพียงเพิ่ม RAM เฉลี่ย 0.10 GB จะเพิ่ม ~฿34 เมื่อ usage เกินขั้นต่ำ จึงต้องวัด TLS memory/connections/heartbeat ก่อนคิดว่าแผนเต็ม 24/7 อยู่ในงบ. Supabase PG ขาลงสำหรับผลจบ + สมมติอ่านกลับ 1% ประมาณ **0.43/1.70 GB** ที่เฉลี่ย/เต็ม ไม่รวม Auth, ranking, ฐานเดิมและโควตาทั้งองค์กร; size/retention ยังเป็น gate แยก.

### ตรวจ RAM เพิ่ม: SSL/TLS จบที่ไหนมีผลกับงบ

[Plain WS idle](socket-floor-plain.json) เปิด socket จริงบน loopback **10,000 สาย** โดย process client แยกจาก server. Server RSS หลัง GC ราว **43.7 MB (0 สาย), 69.3 MB (2,500), 112.5 MB (10,000)**. [TLS ใน Node idle](socket-floor.json) ที่ 2,500 สาย **202.3 MB**. ชุดนี้ไม่มี heartbeat/กติกา/DB/client reconnect หรือ stats ต่อผู้เล่น จึงเป็นหลักฐาน socket layer เท่านั้น ไม่ใช่ 10K เล่นพร้อมกันบน Railway. ไม่บวก RSS lab สองตัวเพื่ออ้างเป็นค่าจริง; ทาง Railway ปกติ [Edge จบ TLS ก่อนส่งไปแอป](https://docs.railway.com/networking/edge-networking).

เอกสาร Edge ไม่ได้ยืนยันว่า egress ถูกเก็บก่อนหรือหลัง TLS ในหน่วยเดียวกับที่วัด จึงคง 107 B เป็นสมมติฐานหลักแบบระวัง. [ความไวถ้า meter คิด 85 B ก่อน TLS](edge-meter-sensitivity.json): ที่ 10K เต็ม, direct fail 15%, control แบบเดิม, WSS ~฿412 แทน ฿447, TURN จำกัด ~฿374 แทน ฿399; ทั้งคู่ยังเกิน 350. Control แบบบางลงที่ยังไม่ผ่าน field test เทียบได้ ~฿357/฿319 ก่อนภาษี/ค่าอื่น. ไม่ฟันธงราคาโดยไม่ได้อ่าน meter จริง.

## แผนตรวจมือถือไทยและเงื่อนไขที่จะเปิด TURN

- ใช้ [ผลวัดมือถือไทยจาก nPerf](https://media.nperf.com/files/publications/TH/TH-Barometer-mobile-connections-nPerf-2025_7907.pdf#page=10) เป็นบริบทเพื่อเลือกเครือข่ายและเวลา (ผล latency ของ AIS/TrueMove H/dtac มีความต่างช่วง busy/idle) **ไม่ใช่หลักฐาน IPv4/IPv6, CGNAT, P2P หรือตัวเลข relay ของ Lucky Game**. ไม่มีหลักฐานว่าเครือข่ายใดในไทยจำเป็นต้องใช้ TURN ทุกครั้ง. งานนี้ไม่มีมือถือไทยเชื่อมกับเครื่องแล็บและไม่เปิด endpoint ใหม่.
- เกณฑ์วัดภาคสนาม: Android Chrome และ iPhone Safari จริง, AIS ↔ True/dtac, ค่ายเดียวกัน, Wi‑Fi ↔ SIM, 4G/5G แยก, กรุงเทพและนอกกรุงเทพ/ช่วง peak, ปิดหน้าจอและสลับ Wi‑Fi ↔ cellular, Host หลุดกลางตา. ทดสอบตรง + WSS ก่อน; ภายหลังทดสอบ TURN แบบจำกัดถ้าได้อนุมัติ. ใช้ matched sessions/turns, รายงานตัวหารและ Wilson interval ของการต่อไม่ติด, p50/p95/p99 จากคำขอถึงผู้เล่นครบ, setup/failover/first playable/rebind แยกกัน. บันทึกชนิด ICE pair, เวลาเปิด link, bytes ต่อ link และ TCP/UDP ที่ใช้ **ไม่เก็บ IP, SDP หรือ token**. ต้องตรวจการคงผลทอย/คะแนนเดิมและการกู้คืนก่อนใช้สถิติ latency ตัดสิน.
- หาก WSS สำหรับบางกลุ่มมีปัญหาจริง ให้ทดสอบ TURN แบบ relay-only เฉพาะกลุ่มนั้นภายใต้ opt-in privacy และงบที่อนุมัติ: key ระยะยาวอยู่ backend, [credential อายุสั้นและ revoke ได้](https://developers.cloudflare.com/realtime/turn/generate-credentials/), จำกัดการออกตาม room/seat/session และ rate limit. กันอย่างน้อย 300 GB จากตัวอย่าง 1,000 GB และหัก SFU/ผู้ใช้ร่วมบัญชีก่อนคิดเพดาน. ใช้ account meter + reservations + kill-switch สำหรับการออกใหม่; ไม่คิดว่า dashboard ล่าช้าหรือ TTL เป็น hard cap. เมื่อใกล้เพดานให้คง WSS และอย่าเปิด allocation ใหม่; ห้ามผ่อนความถูกต้องของผลทอย/คะแนนเพื่อรักษางบ.

**ผลรวม:** เลือก STUN + WSS รายที่นั่งก่อน เพราะมีทางเล่นเมื่อ direct ล้มโดยไม่สมัคร relay, และกรณีสูงสุด 10K/เฉลี่ย 2.5K ดูมีงบเผื่อในโมเดล. 10K ตลอดเดือนยังไม่มีทางที่ยืนยันได้ว่าไม่เกิน ฿350. งานต่อไปวัด control-plane/peak socket และทดสอบภาคสนามบน endpoint ส่วนตัวที่ได้รับอนุญาต; ถึงค่อยตัดสินใจเปิด TURN. รอบนี้ไม่มีค่าใช้จ่ายใหม่ ไม่เปิด Cloudflare/Railway endpoint ไม่แตะ Supabase/Production/เงินจริง/UI v12. P0–P6 และ hosted 1K HOLD คงเดิม.

### ทำซ้ำในเครื่อง
จาก root ของ repo ใช้ Node 24, OpenSSL และ install dependencies จาก lock ของ QA เท่านั้น:
```sh
cd qa/player-host-lab
npm ci --ignore-scripts --no-audit --no-fund
cd v3
node --test selective.test.mjs turn-guard.test.mjs
bash run-fanout.sh > fanout.json
LUCKY_V3_PLAIN=1 bash run-fanout.sh sockets > socket-floor-plain.json
bash run-fanout.sh sockets > socket-floor.json
python3 model.py > model.json
```
