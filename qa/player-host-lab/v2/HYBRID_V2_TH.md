# Hybrid P2P V2: ผลทอยขนาดเล็ก, ย้าย Host โดยไม่รอ ICE, และคะแนนที่ไม่ซ้ำ

**สถานะ:** Hybrid เป็นทางเลือกหลักสำหรับการทดลองลดต้นทุน ไม่ใช่ทางเดิน Production. โค้ด/ผลอยู่ใน QA แยก. คง checkpoint เดิม [`5c7927d2`](https://github.com/jtkmanga/Lucky-Game-GDevelop/tree/5c7927d2a497dece96103cba44ee2baec2434d33) และ [ต้นแบบ V1 `38a832e0`](https://github.com/jtkmanga/Lucky-Game-GDevelop/tree/38a832e032501b443bd241960c75750c0919f62f). ไม่มีการ Deploy, ใช้โควตา Supabase, เปลี่ยน UI v12, รับเงินจริง, เปลี่ยนแพ็กเกจ หรือเพิ่มค่าใช้จ่าย. P0–P6 โค้ด/ทดสอบ/พร้อมจริงคงเดิม: 100/100/n/a, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0 รวม 79.20/87.35/55.37%. **1K บนโฮสต์ยัง HOLD.**

## เส้นทางข้อมูลที่ทดสอบ

- ผู้เล่นส่งคำขอ roll แบบ 8 ไบต์ใน WSS ที่ยืนยัน claim ของที่นั่งในแล็บ หน้าที่ผู้ตัดสินยังอยู่ที่ service: ตรวจ room/seat/generation/epoch/revision/เวลา, ใช้ RNG ที่ service คุม, ออก packet ลงลายเซ็น 83 B. ใน production โทเคน Google และสิทธิ์ VIP ต้องมาจาก Supabase Auth/สิทธิ์ฝั่งระบบ ไม่ใช่จาก Host. แล็บใช้ RNG กำหนดซ้ำได้เพื่อเปรียบเทียบการเดินเกมเดิมทุกทาง และ claim สังเคราะห์ใช้ครั้งเดียว.
- ผู้เล่น Host ส่ง packet ผ่าน DataChannel อีกสามทาง; ทุกคนตรวจลายเซ็นและนำ event ไปสร้าง state เอง. หาก peer ได้ช้ากว่า 240 ms ให้ร้องขอ receipt เดิมผ่าน WSS เฉพาะเครื่องที่ขาด ไม่ทอยซ้ำและไม่เรียก DB. ลายเซ็นและลำดับทำให้ packet เก่าใช้เปลี่ยนผลไม่ได้.
- authority ตรวจ heartbeat/lease จากนาฬิกา monotonic; ห้อง Free4 ต้องมี 3 ที่นั่งที่ยังตอบก่อนย้าย Host. หากไม่ถึงให้หยุดรอ ไม่ให้ลูกข่ายประกาศผลเอง. เมื่ออายุ lease หมด ย้าย Host พร้อมเพิ่ม epoch; WSS กระจายผลให้เล่นต่อระหว่างตั้ง P2P ใหม่. Host เก่ากลับมารับ session generation ใหม่และเข้ามาเป็น peer; ไม่ได้แย่ง Host กลับอัตโนมัติ. การจัดการ heartbeat/join/snapshot ยังเป็นการเรียกใน process ของแล็บ; ไม่ใช่หลักฐานว่า control plane หลาย Railway replicas พร้อมใช้หรือค่า heartbeat เป็นศูนย์.
- DB เขียนเฉพาะตอนจบแมตช์: service สร้างคะแนน, transaction เพิ่ม match result และ award โดยผูก match ID, ตรวจ digest เมื่อ retry เพื่อไม่อ่าน JSON ทั้งก้อน. เมื่อผลบันทึกยังไม่ยืนยัน ห้ามปล่อยผลจบเกมและ retry receipt ลงลายเซ็นเดิม (ไม่สุ่มลูกเต๋าใหม่). PostgreSQL เก็บสรุปผล คะแนน และ receipt ที่ตรวจได้ ไม่เก็บ event log ที่ใช้แสดงย้อนหลัง. State ระหว่างแมตช์ยังอยู่ใน RAM ของ authority; กู้เมื่อ Host/ผู้เล่นหลุดได้ แต่ยังไม่ทดสอบ authority crash ระหว่างแมตช์หรือผลคะแนนข้ามหลาย writer.

## ผลที่วัดจริงในเครื่อง (ไม่ใช่มือถือจริง/โฮสต์จริง)

[ผล WSS/WebRTC](integrated.json): matched 16 ตาต่อทาง, ส่งไปครบทุกที่นั่ง. TCP meter นับ TLS ciphertext หลัง handshake เท่านั้น ไม่รวม IP/TCP headers, Auth, signaling หรือ snapshot. TURN meter นับ UDP payload ขา client↔coturn จริงแบบ local สองขา relay-to-relay โดยไม่เก็บเนื้อหาหรือ credentials.

| เส้นทาง | WSS ฝั่ง service ขาลง B/ตา | p95 ส่งคำขอจนทุกที่นั่งตรงกัน | ตาแรกที่เล่นต่อหลัง Host หลุด |
|---|---:|---:|---:|
| Compact WSS กลาง ส่ง 4 สำเนา | 428 | 8 ms | ไม่มี Host |
| Hybrid direct | 107 | 78 ms | 279 ms |
| Hybrid TURN local ไม่จำลองความเสียหาย | 107 | 19 ms | 326 ms |
| Hybrid TURN จำลองลิงก์มือถือ | 134 | 250 ms | 295 ms |

ความต่างระหว่าง direct กับ relay ปกติเป็นความแปรปรวนรอบสั้น ไม่ใช่หลักฐานว่า relay เร็วกว่า. Packet **83 B → 85 B หลัง WebSocket framing → 107 B หลัง TLS** ต่อสำเนา. Hybrid ลด service steady bytes **75%** เทียบ compact WSS 4 สำเนา ไม่ใช่ลด egress ทั้งระบบ 75%; งานกระจายผลส่วนหนึ่งย้ายไปผู้เล่น/TURN. Control WSS ขาขึ้น **36 B/ตา** ทั้งคู่ ไม่รวม reconnect/heartbeat. Hybrid steady ส่ง DataChannel 3 × 83 B/ตา ก่อน overhead.

- โปรไฟล์เครือข่ายจำลองบน UDP relay: หน่วง 24–56 ms ต่อเที่ยวในช่วงเปิดการจำลอง, ตัดทุก packet ลำดับที่ 67 (ประมาณ 1.5% โดยกำหนด deterministic), มี packet หล่นทั้งสองทิศ. [ก่อนเพิ่ม fallback ทันที](initial-recovery.json) ต้องรอ ICE ล้มเหลวสองรอบจนกว่าจะเล่นต่อราว **13.2 วินาที**. เมื่อใช้ [WSS bridge ระหว่างสร้าง ICE](bounded-migration.json) เกมกลับมาเล่นใน ~0.33s แต่ระหว่างเล่นยังมี p95 **1.11s**; [หลังเพิ่ม receipt repair](integrated.json) p95 **0.25s**, เรียก WSS ช่วย 4 ที่นั่งในช่วงวัด. เป็นคนละรอบสั้น ไม่ใช่ SLA.
- ทั้ง direct/relay ปกติตัด Host หลัง authority รับ revision 18 แต่ก่อนส่ง, เก็บ revision 18 ไม่ย้อนหรือเขียนคะแนนเพิ่ม, Host ขยับ epoch 2, อดีต Host กลับเป็น peer และทั้ง 4 คนถึง revision 26. รอบจำลองลิงก์มือถือเดินต่อได้ทาง WSS แต่ **เชื่อม P2P รอบใหม่ไม่สำเร็จสองครั้ง**; อย่าเรียกว่ากลับไป P2P สำเร็จ. First playable วัดจากสั่งตัด Host ในแล็บถึง state ตาแรกตรงกันเต็ม; เวลารอ lease ในแล็บ 320 ms ไม่ใช่ค่า lease ที่อนุมัติสำหรับอินเทอร์เน็ตจริง.
- TURN วัด **666 B/ตา** ขาลงช่วง 16 ตาในห้องหนึ่งและ **130.2 B/s ต่อ link** ขาลงช่วง idle 36 วินาที (3 links รวม 14,064 B). [ผล idle](idle-turn.json). ค่านี้เป็นพฤติกรรมเวอร์ชัน werift/coturn ทดสอบ ไม่ควรย้ายอัตราไปใช้กับ Chrome/Safari โดยตรง; การบวก burst+idle ในแบบจำลองตั้งเผื่อไว้และอาจนับ keepalive ซ้ำบางส่วน. เปอร์เซ็นต์ relay จริงของผู้เล่นยังไม่วัด.
- [PostgreSQL 17 แยกในเครื่อง](pg-smoke.json) ทดสอบ 3 จบเกม ×65 ตา: ปกติ, rollback ก่อนเขียน awards, และบันทึกสำเร็จแต่จำลองเสีย ACK. ไม่พบ wire bytes ของ PostgreSQL ในตาที่ไม่จบ. รอบปกติเมื่อจบ match ขาลง **163 B**, ขาขึ้น **1,113 B** เทียบ [แบบเก็บประวัติเต็ม](pg-full-record.json) **4,585 B ขาขึ้น**; เก็บ JSONB **930 B/ผล** (ก่อน digest/index/pages/คะแนน/ตารางอื่น). Replay หลัง ACK หายอ่านเพียง **240 B ขาลง** เทียบ [รุ่นอ่าน payload ซ้ำ](pg-no-history.json) **1,374 B**; ไม่ได้เพิ่ม result หรือ award แถวที่สอง. อ่านกลับผ่าน connection ใหม่และตรวจ receipt ได้; ไม่อ้างว่าทดสอบ restart authority. บัญชีผู้เล่นทดสอบอ่าน/แก้ private schema ไม่ได้, writer ไม่มี UPDATE คะแนน และผู้เล่นไม่มีสิทธิ์เข้า VIP หาก callback ไม่ยืนยัน; ยังไม่ทดสอบ Google, Supabase RLS, Auth refresh หรือ entitlement จริง. [ชุดถดถอย 6/6](regression.tap).
- [เครื่องจำลองเฉพาะ logic authority](capacity.json) ใช้ 2,500 room objects / 10,000 claims สังเคราะห์, 12,500 ตา, **0.163 ms CPU/ตา**, RSS ท้ายรอบ **154 MB**. ไม่ใช่ 10,000 sockets, 10,000 อุปกรณ์, TLS, GPU หรือ hosted soak. RSS/CPU ของ end-to-end แบบหนึ่งห้องใน JSON รวม client/relay proxy/authority จึงไม่ใช้เป็นค่า Railway ต่อ 10K.

## ประมาณต้นทุนรวมตามสมมติฐาน

ใช้ 720 ชม., 34 บาท/USD, Free4 เต็มห้อง, 10s ต่อตาต่อห้อง, 15% ของ traffic ผ่าน relay, 5% ตาใช้ WSS fanout แทน และสมมติการเปิด connection/logins/retention อยู่ในขอบเขตที่ระบุใน [โมเดล](budget.py) และ [ผล](budget.json). Railway ใช้ [อัตราสาธารณะ](https://docs.railway.com/pricing) พร้อม floor $5 เพื่อเทียบเท่านั้น; TURN ใช้ [ตัวอย่าง 1,000 GB ก่อนคิด $0.05/GB](https://developers.cloudflare.com/realtime/turn/faq/) ไม่ได้สมัครหรือเลือกผู้ให้บริการ; Supabase คิด $0 **เฉพาะเมื่อ Free ใช้งานได้จริงและโควตารวม/ขนาด DB/บัญชีพอ** ([uncached 5 GB ใช้ร่วมกันทั้ง org](https://supabase.com/docs/guides/platform/manage-your-usage/egress)). ไม่รวม VAT, ค่าแผนที่ยังไม่ยืนยัน, Auth traffic, ranking, HA/failover, บริการอื่นหรือค่าเผื่อ. ตัวเลข legacy มาจาก [checkpoint เดิม](../../p5-hosted-sustained-readiness/HOSTED_COST_SCENARIOS_TH.md) workload ไม่ตรงทั้งชุด; ผล 100/60m บน Railway ที่วัดจริงยังคง $0.0226 เฉพาะเครื่องเกม ไม่ใช้ยืนยันตาราง projected.

| Peak / เฉลี่ย | เดิม Railway อย่างเดียว (฿) | Hybrid Railway + TURN + Supabase แบบมีเงื่อนไข (฿) | TURN GB | Supabase PG ขาลง GB เฉพาะผลจบ + 1% อ่านกลับ |
|---|---:|---:|---:|---:|
| 100 / 100 | 549 | 170 | 4 | 0.02 |
| 100 / 25 | 171 | 170 | 1 | <0.01 |
| 1,000 / 1,000 | 8,271 | 170 | 44 | 0.17 |
| 1,000 / 250 | 2,277 | 170 | 11 | 0.04 |
| 5,000 / 5,000 | 20,440 | 228 | 222 | 0.85 |
| 5,000 / 1,250 | 5,376 | 170 | 56 | 0.21 |
| 10,000 / 10,000 | 24,600 | **416** | 444 | **1.70** |
| 10,000 / 2,500 | 6,481 | **196** | 111 | **0.43** |

- 10K ตลอดเดือนยังเกิน 350 แม้ TURN ตัวอย่างยังฟรี. เมื่อทุกไบต์ต้องผ่าน TURN: **ประมาณ ฿3,777** ที่ 10s/ตา (Railway ฿440 + TURN ฿3,337, แบบจำลอง TURN ใช้ ~2,963 GB); 10K peak/เฉลี่ย 2.5K ใน sensitivity เดียวกัน ~฿202 ก่อนค่าไม่ทราบ. ถ้า 5s/ตา ~฿609 (เต็ม) หรือ ฿244 (เฉลี่ย) ที่ relay 15%; rate สมมติไม่ใช่ผลจริง. ที่ 10K เต็ม 10s แบบลด chatter/control ลงอีก (ยังไม่วัด) เหลือ ~฿361 ก่อนค่าเผื่อ. ไม่ควรตัด fallback หรือยอมให้แก้คะแนนเพื่อให้ลงงบ.
- ความเสี่ยง Supabase ไม่ใช่แค่ egress: 10K เต็มที่ 10s/ตาใช้ **~309 MB ของ JSONB ต่อ 24 ชม. ก่อน digest, index, awards, Auth, WAL และข้อมูลอื่น**. ที่ 5s/ตาเกิน 600 MB ของ JSONB ต่อวันแล้ว. การเก็บครบ 30 วันบน Free ยังไม่สมเหตุผล; ต้องวัดการจัดเก็บและออกแบบผลสรุป/retention ที่ไม่เปิด replay หลังลบหลักฐาน. **ห้ามตีความ Supabase ฿0 เป็นการอนุมัติใช้จริง** โดยเฉพาะโควตาของ org ก่อนหน้าเคยเต็ม. การใช้งาน Railway TURN และ Supabase จริงของสถาปัตยกรรมนี้รอบนี้ **ไม่มี**.

## ทำซ้ำและงานที่ยังขาด

เก็บเครื่องหลักไว้; ชุดนี้รัน local เท่านั้น. จาก root ของ repo ใช้ Node 24, openssl, npm dependencies ของแล็บ, coturn 4.6.1, PostgreSQL 17/pg. ติดตั้ง deps ตาม lock ของแล็บ; PostgreSQL driver ใช้จาก runtime เดิมผ่าน LUCKY_PG_PATH หรือ dependency pg จาก local.

```sh
export LUCKY_RULES_PATH="$(pwd)/backend/railway/rules.js"
cd qa/player-host-lab
npm ci --ignore-scripts --no-audit --no-fund
cd v2
node --test host-authority.test.mjs ../lab.test.mjs
LUCKY_TURNSERVER="$(command -v turnserver)" bash run-v2.sh
LUCKY_TURNSERVER="$(command -v turnserver)" bash run-v2.sh relay-idle
# ตั้ง PGBIN ให้ชี้ไปยัง bin PostgreSQL 17 และ LUCKY_PG_PATH ถ้าใช้ pg จาก runtime เดิม
bash run-pg.sh
node --expose-gc capacity.mjs
python3 budget.py ../../p5-hosted-sustained-readiness/operator/cost-model/scenarios.json --out budget.json
```

[แผนตรวจโทรศัพท์และเกณฑ์ออกจากแล็บ](MOBILE_GATE_TH.md). เริ่มขั้นถัดไปแล้ว: [ตัวเลือกเส้นทางที่คุม TURN/WSS budget](relay-choice.mjs) ผ่าน [2/2](relay-choice.tap) ในเครื่อง; ยังไม่ผูกเข้าผู้ให้บริการ. จากนี้ลด control traffic และทำ WSS fallback แบบเลือกเฉพาะ peer ที่ต้องใช้; วัดเวลาและ bytes ด้วย 2 เครือข่ายจริงก่อนใช้ตัวเลขทำนาย TURN. การทดสอบมือถือจริงต้องมีอุปกรณ์/เส้นทาง QA แบบส่วนตัว; ตอนนี้เครื่องที่เข้าถึงได้มีเพียง cloud executor และไม่ได้เปิด public. ไม่ปล่อย pipeline ข้อมูลหรือ test credential ออกสู่ภายนอก.
