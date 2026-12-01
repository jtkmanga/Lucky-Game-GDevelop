# Lucky Game: ต้นแบบห้อง Free4 แบบ Player Host และ Hybrid P2P

**ข้อสรุป:** ทดลอง Hybrid ต่อได้ แต่ยังไม่แทนระบบหลักหรือเปิดใช้กับอันดับจริง. Pure Player Host เหมาะกับห้องเล่นขำ ๆ แบบไม่เก็บคะแนนเท่านั้น. ยังไม่มีหลักฐานว่า 10,000 คนตลอด 24 ชม. อยู่ในงบ 350 บาท. Checkpoint ก่อนเริ่ม: [D15 `5c7927d2`](https://github.com/jtkmanga/Lucky-Game-GDevelop/tree/5c7927d2a497dece96103cba44ee2baec2434d33). หลักฐานจากระบบเดิม: [Railway 100 คน/60 นาที](../p5-hosted-sustained-readiness/SOAK_67F8D64C_60MIN_TH.md), [10K ระยะสั้นในเครื่อง](../p5-hosted-sustained-readiness/QUEUE_REGISTRATION_TH.md), [ฐานแบบจำลองต้นทุน](../p5-hosted-sustained-readiness/HOSTED_COST_SCENARIOS_TH.md).

## สิ่งที่ทดลอง

- แยกหนึ่งห้องหนึ่ง state machine; Free4 ใช้สามลิงก์แบบดาว ไม่ใช้ full mesh 6 ลิงก์. Host กระจาย event; แต่ละเครื่องเดินกติกาและสร้าง UI state เอง. ใช้ rules.js เดิม blob `e5436edac8fe597b726a166e7fcd08df09a73bd8` (ทดสอบ map 1 ไม่รับรอง UI, แผนที่อื่น, กติกาคะแนนใหม่ หรือ VIP).
- **Pure:** Host กำหนดผลทอยและเวลาเอง, peer ตรวจลำดับ/นำไปใช้ แต่ไม่พิสูจน์ความยุติธรรมของผลทอย. ไม่เขียน leaderboard, ยอดสะสม, VIP หรือ DB. เมื่อ Host หลุดกลับไปที่ revision ก่อนที่ทุกคนได้รับ; ต้นแบบใช้ harness ยืนยันการส่งครบก่อนขยับตาถัดไป ไม่ใช่ consensus อิสระระหว่างอุปกรณ์.
- **Hybrid:** ผู้เล่นยืนยันตัวตนกับ authority โดยตรง (บัญชี/โทเคนทดสอบแยกจาก DataChannel); authority ตัดสิน actor/epoch/revision/เวลา, เลือก dice จาก CSPRNG, คำนวณคะแนนตามกฎเอง และเซ็น compact event. Host ส่งต่อให้ peer ตรวจ key/ลำดับและคำนวณภาพเกม. Authority ยังเก็บ state เพื่อเช็กผลใน RAM; ช่วยเลี่ยง SQL ต่อทุกตาในต้นแบบ ไม่ได้ย้าย CPU ทั้งหมดไปที่ Host. Ledger ทดสอบอยู่ใน RAM เท่านั้น. โค้ดทดลองออก receipt หลังประมวลผล; ยังไม่ให้สัญญาคะแนน durable หรือการกู้เมื่อ authority process ตาย.
- เมื่อตัดช่องของ Host หลังประมวลผลแต่ก่อนส่ง: Pure ย้อนจากตาที่ยังไม่ถูกกระจาย; Hybrid ดึง snapshot ที่เซ็นแล้วและรักษาตาที่รับสำเร็จ. ใช้ epoch ใหม่และปฏิเสธ epoch เก่า. การเลือก Host เป็นตัวควบคุมแล็บ (กำหนดสามที่นั่งที่รอด); ยังไม่ใช่ระบบจับ heartbeat/partition, lease แบบ HA หรือการสังเกตมือถือจริง. รองรับ 1 Host dropout ในรอบนี้เท่านั้น.
- ต้นแบบสร้าง/แลก SDP ใน runner เดียว, TCP/UDP loopback เท่านั้น. ไม่มี public signaling, STUN ภายนอก, DB หรือ Google OAuth. HTTP fixture, ตัวเลื่อนเวลา, คำสั่งย้าย Host และค่า TURN แบบใช้ครั้งเดียวเป็น **ของแล็บเท่านั้น**. ห้ามเปิด listener ออกภายนอก.

### หลักฐานวัดจริง (ไม่ใช่ภาคสนาม)

WebRTC (ICE/DTLS/SCTP) ใช้ werift 0.29.1 จริงทั้ง direct และบังคับผ่าน coturn 4.6.1; ครั้งละหนึ่งห้องจาก 4 เหลือ 3 ผู้เล่นจำลองบนเครื่องเดียว. p95 นับ 22 ตาที่ส่งผลและ ACK จนครบที่นั่งที่ยังเชื่อมต่อ ไม่รวมตาข้าม. Migration นับตั้งแต่ harness แจ้ง loss จน DataChannel เปิด ไม่รวมเวลาตรวจจับ. การทดสอบข้ามตาใช้ clock fixture.

| แล็บ | ICE | p95 turn→ACK | ย้าย Host | Revision หลังย้าย | App bytes ทาง DataChannel ทั้งรอบ |
|---|---|---:|---:|---:|---:|
| Pure direct | host→host | 7.98 ms | 168.62 ms | 7 | 9,724 |
| Hybrid direct | host→host | 11.11 ms | 163.45 ms | 8 | 17,433 |
| Pure forced TURN | relay→relay | 7.65 ms | 193.64 ms | 7 | 9,717 |
| Hybrid forced TURN | relay→relay | 16.18 ms | 167.26 ms | 8 | 17,430 |

ตั้ง DataChannel ใหม่รวม 5 คู่ต่อโหมด/เส้นทาง. Hybrid รักษาตาที่ authority รับก่อน Host หลุดทั้ง 2 เส้นทาง; Pure รักษาตาที่ทุกคนได้รับ ไม่รับตาที่ตกค้าง. แต่ละกรณีข้าม 7 ตาโดยไม่ทอยแทน. ตัวเลข relay ไม่ใช่ความหน่วงอินเทอร์เน็ต; ผลว่า relay p95 ต่ำกว่า direct ใน Pure รอบเดียวเป็นความแปรปรวน ไม่ใช่การเร่งโดย TURN. [Direct JSON](rtc-node-direct.json) · [TURN JSON](rtc-node-relay.json). Chromium ไม่ผ่านขั้นสร้าง ICE เพราะ [เครื่องทดสอบปฏิเสธการอ่าน network interface](CHROMIUM_LIMITATION.md), จึงยังไม่มีข้อมูล Chrome/Safari มือถือ, CGNAT, fallback TCP/TLS, NAT หลากชนิด, mobile background, IP privacy หรืออัตรา TURN จริง.

- [ชุดทดสอบ 4/4](local-tests.tap): timeline ทั้งสองโหมด, รับตาซ้ำได้เพียงครั้งเดียว, ปฏิเสธผิด actor/คะแนนหรือลูกเต๋าจาก client/epoch เก่า/ลายเซ็นถูกแก้/สั่งข้ามก่อนเวลา/คะแนน API ที่ไม่มีอยู่. ปิดเกมและสร้างผลสรุปหนึ่งครั้งใน ledger RAM ในชุดทดสอบแยก. ยังไม่ทดสอบ RLS/Google จริงเพราะไม่มีการเชื่อม Supabase.
- [Authority microbench](authority-bench.json): **2,500 room objects, 12,500 ตา, CPU รวม 1.638 s (~0.131 ms/ตา)**; RSS 42 MB ก่อนสร้างห้อง, 78 MB หลังสร้าง, 132 MB ท้ายรอบ. น้ำหนัก response body เฉลี่ย **232.7 B/ตา**. ไม่มี 10,000 sockets, TLS, DB, signaling, relay, browser หรือบริการจริงในการทดลองย่อยนี้. ค่า 0.033 core ที่ 250 ตา/วินาทีเป็นการคูณคร่าว ๆ ของตัวเซ็นและเดินกติกา ไม่ใช่ต้นทุน Railway.
- เริ่มงานถัดไปแล้ว: [ต้นแบบแพ็กข้อมูลแบบไบนารีพร้อมลายเซ็น](packed-receipt.mjs) **83 B ต่อผลทอย** ก่อน framing/TLS เทียบกับ 232.7 B body (ประมาณ −64%). ถอดค่าได้เท่าเดิมและปฏิเสธ packet ที่ถูกแก้หรือส่งข้ามห้อง/เวลาอ้างอิง. ยังไม่เสียบใน RTC harness หรือเปิดใช้งาน. เป็น payload ที่ส่งผ่าน authority link ไม่ใช่การลด egress ทั้งระบบ.
- [การวัด WebSocket ด้วย event/การเข้ารหัสชุดเดียวกัน](packed-wire-bench.json): 120 ตาต่อกรณี, WS server out ต่อหนึ่งสำเนา **240.8 → 85 B/ตา** (−64.7%); ส่งครบสี่ที่นั่งแบบ authoritative **963.1 → 340 B/ตา**. ทุก frame ตรวจตรงและ binary ตรวจลายเซ็นผ่าน. พบและแก้ Buffer ที่มี byte offset ระหว่างการทดลอง. ตัวเลขช่วยแยกผลจาก encoding กับการลด fan-out (4→1 บนเซิร์ฟเวอร์) แต่ไม่รวม IP/TLS/setup, การ rejoin, และ TURN/RTC อีกสามทาง.

## เหตุผลที่ต้องแก้ DB แยกจาก WebSocket

[รอบวัด PostgreSQL 17 ในเครื่อง](../p5-hosted-sustained-readiness/operator/cost-model/low-load/loopback.ndjson) ใช้ backend ปัจจุบันจาก allopt10 fixture, สอง listener และ peer push; ไม่ใช้ Supabase. เส้นทาง PG ลง/ขึ้นเฉลี่ย: ไม่มี socket **14.7 / 141.5 B/s** (30s), เปิด 4 sockets ไม่ join **16.0 / 154.4 B/s** (30s), หนึ่งห้อง **4.45 / 16.52 kB/s** (145s), สองห้อง **5.80 / 22.82 kB/s** (145s). แยก join (~19.3/18.1 kB ขาลง), ไม่นับ deploy/start/drain ในช่วงคงที่; ช่วงเล่นมี 75 rolls, 3 skips, 1 rematch และ award ledger ตรง 2/2. หนึ่งห้องเต็มเดือนแบบอัตราเดียวกันเท่ากับ **ประมาณ 11.5 GB ขาลง** (สองห้อง 15.0 GB), ไม่ใช่บิล. ค่า fixed idle แบบไม่มีห้องต่ำ แต่การเริ่มเล่นเปิด polling; จึง **ถอนการใช้ “เฉลี่ย 5–7 คน” เป็นกรอบที่เชื่อถือได้** จนกว่าจะวัด duty cycle และตัดการ polling. เป้าหมาย 4GB หลังสำรอง 1GB เทียบกับ [Supabase 5GB uncached ระดับองค์กร](https://supabase.com/docs/guides/platform/manage-your-usage/egress) ต้องนับ Auth/leaderboard/การกู้คืนด้วย.

## เปรียบเทียบแบบตัดสินใจ

| หัวข้อ | Railway authoritative เดิม | Pure Player Host | Hybrid Player Host |
|---|---|---|---|
| CPU/RAM/Egress | Server คุมและกระจายทั้งห้อง; DB poll/commit ใช้ทรัพยากรทุกห้องที่ active | Player Host คำนวณและส่ง 3 ทาง; server เหลือ login/signaling ตามดีไซน์ ไม่ได้เป็น serverless ทั้งหมด | Railway ดูแล signaling+RNG/เวลา/สิทธิ์/เซ็นผล; ตัด DB poll และ server fanout ใน steady path ที่ออกแบบ แต่ยังมี RAM/receipt/heartbeat |
| เสถียรภาพ | ดีกว่าเมื่อมือถือปิดจอหรือแต่ละคนมี NAT; ระบบกู้ใน DB มีหลักฐานก่อนหน้า | Host หลุดหรือพักแอปทำให้หยุดชั่วคราว, fork/ย้อนตาได้; ไม่เหมาะกับคะแนนจัดอันดับ | ตาที่เซ็นรักษาได้เมื่อ Host หลุด; ต้องทำ lease, reconnect และ durable settlement ก่อน ranked. ถ้า authority ตายยังไม่ผ่าน |
| โกง/บัญชี | Server กำหนด dice และคะแนน | Host เลือกผล/หยุดคนอื่นได้; ห้ามนำผลเข้าคะแนนบัญชี | Host แก้ผลหรือออก signature ไม่ได้ แต่ยังหน่วง/ซ่อนผลได้; ให้ peer ขอ snapshot จาก server เมื่อ timeout แบบ rate-limited |
| ความหน่วง/ความเป็นส่วนตัว | เส้นทางผ่าน Railway ที่เดียว คาดการณ์ง่ายกว่า | Direct อาจสั้นลง หรือช้าตามเน็ต Host; peer อาจเห็น IP | มี authority RTT ก่อนส่ง; relay เพิ่มช่วงทาง; fallback WebSocket จำกัดขนาด และคุม privacy ก่อนรับคนจริง |
| DB/TURN | ไม่ใช้ TURN; ใช้ PG/Supavisor ต่อสถานะและคะแนน | ต้องมี signaling/login สำหรับบัญชี; ไม่มีคะแนนถาวร. TURN ขึ้นตามโครงข่าย | ต้องเขียนคะแนนท้ายเกมและ checkpoint ที่คุมงบ; TURN/TLS/WSS fallback มีต้นทุนตามสัดส่วน |

**ขอบเขตห้ามผ่อน**: ไม่ส่ง OAuth/JWT, TURN credentials ระยะยาว, service role หรือ DSN ให้ peer. ผูก `uid → room → seat → connection generation` กับ API ที่ยืนยัน session และสมาชิก, room-scoped signaling พร้อม TTL/rate limit, epoch แบบ lease/fencing, no client score writes, RLS/default deny. ให้ระบบจัดอันดับเติมคะแนนจากผลที่ authority สร้างเองด้วย unique match/event และ transaction; คงเส้นทางเดิมจนทดสอบ restart/retry ผ่าน. Host เห็นเฉพาะ event ที่ต้องแสดง; โหมด privacy อาจบังคับ relay และเพิ่มต้นทุน. ไม่ลดความปลอดภัยบัญชีและ DB เพื่อเป้าต้นทุน.

## งบ 350 บาท: ประมาณการ ไม่ใช่ใบเสนอราคา

คิด 720 ชม./เดือน, 34 บาท/USD เป็นสมมติฐาน, ทุกคนในห้องเต็ม Free4 โดยเฉลี่ย, 10 วินาที/ตา/ห้อง (เฉลี่ย 10K เต็ม = 250 ตา/s), สมมติ 15% ของ **ไบต์** ผ่าน relay (ไม่ได้วัดจากผู้เล่น). ตารางรวมค่า Railway กับ TURN ตัวอย่าง แต่ไม่รวม DB/Auth, ภาษี, HA, WebSocket fallback หรือค่าแผน TURN ที่อาจต้องมี. ใช้ [Railway public rates](https://docs.railway.com/pricing) และ floor $5 แบบ Hobby **เพื่อเทียบเท่านั้น ไม่อัปเกรด**. คิด TURN 1,000 GB แรกและ $0.05/GB หลังจากนั้นเป็น [ตัวอย่างอัตราสาธารณะ Cloudflare TURN](https://developers.cloudflare.com/realtime/turn/faq/) ไม่ใช่การเลือกเปิด Cloudflare. สูตรให้ 1,100/1,400 B ต่อเกมตาผ่านลิงก์รวม แล้วเพิ่ม keepalive 25 B/s ต่อ link, signaling/heartbeat แยก. จะมีโครงข่ายคิดสองขาของ relay; ตัวเลขใช้ sensitivity 100% และไม่ถือว่า traffic จะฟรี. [สูตรและทุกสมมติฐาน](cost.py) · [ผล 5s/10s และ 0/5/15/100% relay](cost-scenarios.json).

| Peak / เฉลี่ยจริง | เดิม Railway อย่างเดียว* | Pure + TURN ตัวอย่าง | Hybrid compact 256 B + TURN ตัวอย่าง | Hybrid HTTP 640 B + TURN ตัวอย่าง |
|---|---:|---:|---:|---:|
| 100 / 100 | ฿549 | ฿170 | ฿170 | ฿170 |
| 100 / 25 | ฿171 | ฿170 | ฿170 | ฿170 |
| 1,000 / 1,000 | ฿8,271 | ฿170 | ฿170 | ฿170 |
| 1,000 / 250 | ฿2,277 | ฿170 | ฿170 | ฿170 |
| 5,000 / 5,000 | ฿20,440 | ฿170 | ฿290 | ฿502 |
| 5,000 / 1,250 | ฿5,376 | ฿170 | ฿170 | ฿187 |
| 10,000 / 10,000 | ฿24,600 | ฿183 | ฿540 | ฿963 |
| 10,000 / 2,500 | ฿6,481 | ฿170 | ฿227 | ฿332 |

\* เดิมมาจาก cost checkpoint และ workload ไม่ตรงกันทั้งหมด (ไม่ได้ทำ A/B บนโฮสต์). Pure 10K เต็มที่ 10s / 100% relay เป็น **฿521** (1,199 GB); Hybrid compact **฿1,208** (1,393 GB). ที่ 5s, 10K เต็ม: Pure **฿183–1,733**, Hybrid compact **฿856–3,066** จาก 15% ถึง 100% relay. ถ้า self-host relay ให้คิดทุก GB ที่ผู้ให้บริการคิดค่า egress (plus CPU/RAM ของ relay); ไม่ใช้ free-tier สมมติข้ามผู้ให้บริการ. ตัวเลข 10K peak/2.5K เฉลี่ยต่ำกว่า 350 เป็น **สมมติฐาน** ไม่ใช่หลักฐานรองรับ 10K หรือ DB ต่ำกว่าโควตา.

Hybrid 10K เต็มที่ 10s ถ้ากำหนดงบ 350 บาท สมมติฐาน CPU/RAM/signaling เดิมและ **TURN $0** เหลือเฉลี่ย **83.9 B/ตา** สำหรับ authority outbound ทั้งหมด. ที่ 5s เหลือ **26.5 B/ตา**. แม้แพ็กเป็น 83 B ยังไม่รวม overhead/DB; ไม่ควรประกาศว่าแตะงบ. แนวลดต่อ: ใช้ link คงอยู่ข้าม rematch, ลด signing/control round trips อย่างไม่ลดการตรวจ actor/ลำดับ, ใช้ผลทอยชุดที่ไม่ได้เปิดเผยล่วงหน้าและลายเซ็น/commit แบบกลุ่มเมื่อพิสูจน์ความปลอดภัยและ latency แล้ว. เปรียบเทียบทางเลือก **server-authoritative relay ส่ง compact event แบบเดียวกันโดยไม่ใช้ TURN** ควบคู่กับ P2P เพื่อแยกประโยชน์ของ encoding/DB ออกจากประโยชน์ของ topology.

DB Hybrid ยังไม่วัด: แบบจำลอง 80 ตา/เกมและ finalization ขาลง 192 B/เกม ให้ **1.56 GB/เดือน** ที่ 10s, **3.11 GB** ที่ 5s (10K เต็ม) เฉพาะ response ท้ายเกม, ไม่รวม SQL/WAL, TLS, auth, duplicate readback, poll, checkpoints หรือบันทึกจำนวนมหาศาล. ที่ 5s ประมาณ 16.2 ล้านเกม/เดือน; ถ้าเก็บ idempotency row 64 B ทุกเกมทั้งเดือน จะเกิน 1 GB ก่อน index. ต้องออกแบบ retention ให้พ้นช่วง replay/restore โดยไม่ทิ้งความถูกต้องคะแนน. ไม่ใช้โควตาเพิ่มในรอบนี้.

## ทำซ้ำ / เกณฑ์ก่อนเปลี่ยนระบบ

จาก root ของ repo (Node 24); ติดตั้ง dependency ในโฟลเดอร์แล็บเท่านั้นก่อนรัน RTC. coturn ทดสอบแบบ localhost และเปิดเฉพาะระหว่างสคริปต์.

```sh
export LUCKY_RULES_PATH="$(pwd)/backend/railway/rules.js"
cd qa/player-host-lab
node --test lab.test.mjs
node --expose-gc authority-bench.mjs
npm ci --ignore-scripts --no-audit --no-fund
node node-rtc-test.mjs
node packed-wire-bench.mjs
bash run-local-turn.sh
# บน workstation ที่ browser enumerate interfaces ได้:
# LUCKY_CHROMIUM=chromium node rtc-test.mjs
python3 cost.py ../p5-hosted-sustained-readiness/operator/cost-model/scenarios.json
```

ต่อจาก packet 83 B และ WS-local comparator: รวม compact receipt ใน hybrid, วัด bytes ระดับ TLS และ TURN สองขาใน harness เดียวกัน ก่อนขยับไปหลาย browser/เครือข่าย. คงเกณฑ์ครบทุกที่นั่ง/ไม่มีคะแนนซ้ำและจำลอง crash ของ authority โดยให้ไม่มี durable award ก่อน transaction ผ่าน; วัด fallback และ peak/budget จริงก่อนเสนอ pilot. P0–P6 โค้ด/ทดสอบ/พร้อมจริงคงเดิม **100/100/n/a, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0** รวม **79.20/87.35/55.37%**. [Hosted 1K ยัง HOLD](../p5-hosted-sustained-readiness/RAILWAY_1K_QUOTA_HOLD_TH.md). ค่าใช้จ่ายใหม่ **$0**, ไม่ Deploy, ไม่แตะ Production, ไม่แก้ UI v12, ไม่เปิดรับเงินจริง.
