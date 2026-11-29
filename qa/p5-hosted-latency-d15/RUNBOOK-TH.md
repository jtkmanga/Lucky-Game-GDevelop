# P5 Free4: วัดเวลาจับคู่บน Staging ก่อนขยายหลายห้อง

แผนตรวจรับ ไม่ใช่ผลทดสอบ hosted และไม่ใช่คำอนุมัติ Deploy. รุ่นแอปที่ pin คือ
`ea3522f1e927805ebed75f8120817dbcd64b402f` (branch `qa/p5-allocator-contention-d15`).
ไฟล์ evaluator นี้อยู่สาขาเอกสาร ไม่ใช่ส่วนที่จะ Deploy.

## ขอบเขตที่ขออนุมัติครั้งเดียว

Railway Staging เดิม, 2 replicas ใน iad ชั่วคราว (ไม่เกิน 1 vCPU/512 MB ต่อ replica),
ห้อง Free4 เดียว, Google QA เดิมสี่บัญชี, Supabase Staging แยกเดิม, ไม่ออกคะแนน.
เพดานที่เสนอ $0.25 จาก Trial, ไม่เกิน 15 นาทีรวมคืนระบบและถอน writer; หยุดเล่นเพื่อเริ่ม rollback ก่อนนาที 12
หรือเร็วกว่านั้นถ้า provider/เวลาจริงไม่เหลือ margin. ค่าใช้จ่ายที่ต้องจ่ายจริงยังไม่ใช่ $0.25;
ไม่อัปเกรด ไม่ซื้อเครดิต ไม่เปิดบริการใหม่. เส้นทาง preflight ผ่าน Codespace 2-core เดิมเฉพาะกรณี
ตรวจเพดาน $5 เดิมได้และหยุดทันทีหลัง probe; ไม่ใช้ Codespace ยิงโหลด.
ห้ามแตะ Production/main/เงินจริง/UI v12. การอนุมัติรอบ c2227732 ใช้แล้ว.

## ก่อนเริ่มนับเวลา

1. Railway ต้องเห็น active `56e41aa8b6d70fc024e59d97bcad47de6a558f88` /
   `26ac94f6-6af1-4266-ab7b-1d324cfc7e58`, 1/1, canRollback, ไม่มี pending patch.
   แม้ active จะแข็งแรง desired เดิมค้าง QA/2; ห้ามกด Redeploy จาก desired. ยืนยันหน้า rollback
   และสิทธิ์ใช้งานก่อนส่ง patch. เช็ก Trial/งบอีกครั้งตอนเริ่ม ไม่ใช้ยอดเก่าเป็นเพดานบังคับของระบบ.
2. ตรวจ DB read-only: marker ตรง isolated ref, ไม่มี playing, ไม่มี scratch/writer, archives 0,
   ledger 3 แถว / 70 คะแนน, ตรวจ roster จริงภายในไม่บันทึก UID. ก่อน Deploy ต้องมี role/binding/
   room ใหม่ตาม [preflight เดิม](https://github.com/jtkmanga/Lucky-Game-GDevelop/blob/ea3522f1e927805ebed75f8120817dbcd64b402f/qa/p5-hosted-d15/NEXT-ACCEPTANCE-TH.md).
   ใช้ Node/pg ที่ pin, Supavisor session 5432, TLS CA เดียวกับ Railway จริง. ต้องได้ pass:true
   (exact role/scope/expiry/RLS). ไม่ใช้ probe ของรอบเก่าแทน. ไม่ทดลอง password ซ้ำหรือ fallback.
3. หลังอนุมัติและ probe ผ่านเท่านั้น: ตรวจ patch ว่ามี service เดียว, exact SHA, 2 replicas
   ตาม limit, เฉพาะตัวแปร QA, ไม่มี shared diff. ตรวจสถานะ 2/2 + startup ทั้งสอง และ isolated Auth
   ก่อนเปิดห้อง. หยุดก่อน Deploy/ก่อนเล่นถ้าพบผลกระทบนอก scope, DB authentication หรือไม่สามารถยืนยัน rollback.

## วัดและตัดสิน

- ใช้นาฬิกา monotonic ตัวเดียวในตัวควบคุมสี่แท็บ. เริ่มรอ UI ก่อนกด จดช่วง [ก่อน click, click
  คืนผล] แต่ละแท็บ; จุดนี้เป็น **คลิกจับคู่คนที่สี่** ไม่ใช่เวลาที่ DB รับคำสั่ง. ใช้
  `#board` visible และ `#roomStatus` ขึ้นห้องออนไลน์จริงเป็นหลักฐาน first playable state;
  เก็บแค่ boolean ว่าห้องเดียวกัน ไม่เก็บ text ดิบ. ช่วง state = [เริ่มการอ่านครั้งสุดท้ายที่ยังไม่พบ,
  สิ้นสุดการอ่านครั้งแรกที่พบ]; ไม่พบภายในเส้นตายให้เก็บ [เริ่มการอ่านครั้งสุดท้ายที่ยังไม่พบ, null].
  timestamp ทั้งหมดเป็น milliseconds จากจุดเริ่มเดียวกัน ไม่เอาเวลาจาก Railway/Supabase มาลบกับเวลา UI.
- v12 แสดง `#matchButton` เป็นรอ 4/4 แต่ไม่ได้แยก field `preparing` ของ WS. บันทึก 4/4 ได้
  เป็น proxy แยก แต่ **ห้าม** ส่งเป็น `preparing` ให้ evaluator หรือเรียกช่วงนั้นว่า backend latency.
  `preparing:null` ถ้าไม่มี observation ที่แยกได้จริง. ห้ามแก้ UI หรือเพิ่ม tracing ที่เก็บ token/ข้อมูลส่วนตัว.
- ก่อนทอย เก็บ `P5_QA_DELIVERY` rev0 start ทั้งสี่ seat จากทั้งสอง instance และ map listener เป็น A/B.
  ตรวจสี่จอห้อง/กระดาน/ตาเดียวกันและ DB มีห้องเดียว. ทอยสี่ตาตามลำดับผู้เล่น เริ่มหลังบันทึกเวลา
  แล้วตรวจ revision/actor, หนึ่ง receipt ต่อการทอย และ ledger ไม่เปลี่ยน. แยก SKIP (ถ้าเกิดขึ้น)
  ออกจาก roll เมื่อ reconcile receipts. ครบทุกเจ้าของได้โดยไม่แก้ routing. ถ้าการกระจายจริงไม่ใช่
  2+2 ให้บันทึก inconclusive ไม่บังคับ reload/เพิ่มห้องเพื่อไล่ผล.
- นับ `55P03` และ `28P01` เฉพาะ log window ของ pilot/role/startup ที่จำแนกได้. บันทึก coverage
  และ window UTC; ขาด log ไม่เท่ากับ 0. ไม่ส่ง raw logs, tokens, UIDs, room IDs หรือข้อมูล Google ลง GitHub.
- เกณฑ์ปฏิบัติการสำหรับ pilot นี้: fourth click → เห็นกระดานครบ ≤10s (upper bound), ช่วงความ
  ไม่แน่นอน ≤1s ต่อ observation, 2+2, state/receipts ตรง, ไม่มี lock timeout/auth error,
  คืนระบบทันและ readback ผ่าน. 10s เป็น gate ของ pilot ไม่ใช่ SLA หรือ p95. ถ้าช่วงคร่อมเกณฑ์,
  log ไม่ครบ หรือกระจายไม่เข้า 2+2 ให้ inconclusive; ไม่อ้าง A/B hosted เพราะรอบ c222 ไม่ได้วัดแบบเดียวกัน.
- รัน `node evaluate.cjs < sanitized-one-room.json`; schema และตัวอย่างใน `evaluate.test.cjs`.
  คำนวณช่วงแบบอนุรักษนิยม; ผล `PASS_ONE_ROOM` ไม่ยืนยัน capacity หรือ Local RTT A/B.
- คืน exact baseline พร้อม readback 1/1; retire เฉพาะ writer รอบนี้, เช็ก/ปิดเฉพาะ session idle
  ของ writer หากจำเป็น, cleanup แบบ guard และตรวจ marker / playing / scratch / writer / ledger.
  บันทึก provider start→removed และเครดิตก่อน/หลังว่าเป็นยอดปัดเศษ; ไม่ใช้ผลต่างแทนต้นทุนที่แน่นอน.

## งานต่อที่แยกจาก pilot นี้: 100 connections

ห้ามใช้ binding ห้องเดียวกับหลายห้องหรือขยายสิทธิ์ writer ข้ามทั้ง schema. ก่อนขออนุมัติ 100 ให้
ทำ local rehearsal ของ scope ใหม่ที่มี roster สังเคราะห์แยกและ room allowlist ล่วงหน้า, cleanup
ตรวจครบทุกห้อง และไม่มีการ deploy fixture Auth bypass. ใช้ตัวสร้างโหลดที่วัด CPU/เวลาได้, เข้าห้องเป็นขั้น
16→40→100 (4→10→25 ห้อง) บนชุดเดียวกัน ไม่เริ่มที่ 1,000; แยก idle connections จาก active play.
บันทึก completed rooms, queue/roll/resume p95/p99, disconnect %, skip drift, DB lock/queries/connections,
Railway CPU/RAM/egress, เวลาจริง/เครดิต. เริ่มจากเกณฑ์เสนอ: 100/100 sockets, 25/25 rooms ไม่ซ้ำ,
0 fatal DB/auth/ledger drift; หยุดถ้าผิด scope, เกิด DB timeout หรือทรัพยากรเกิน 80% สองตัวอย่าง
ติดต่อกัน. ต้องกำหนดราคา/เพดานและระยะที่วัด percentile ได้ก่อนเสนอ hosted; แยก gate 1K/5K/10K
และแผน soak คนละรอบ. ใช้ผล 100 loopback เดิมเป็น baseline ไม่ปัดเป็นผล hosted.

## โปรไฟล์ Singapore Free4 (แยกจาก Virginia เดิม)

ใช้ `node evaluate.cjs singapore-free4 < sanitized-one-room.json` สำหรับรอบ Singapore exact
`ac871876e45b3885de3ee8f6719e414c5073c5b8` เท่านั้น; คำสั่งเดิมไม่เปลี่ยน.
รูปแบบ JSON เดิม: ไม่ส่ง 4/4 proxy เป็น preparing, ไม่ใส่ UID หรือ listener จริง.
อ่าน `timingVerdict` และ `topology` แยก: สอง replica ที่เห็น rev0 ของ 4 seat จริงรับทั้ง 1+3 และ 2+2
แต่ 4+0 หรือหลักฐานไม่ครบไม่ใช่การยืนยัน cross-replica. `PASS_ONE_ROOM` ยังต้องผ่านเวลา,
state, receipts, การตรวจ log และการคืนระบบ ตาม schema เดิม. ก่อนใช้ output ต้องยืนยันภูมิภาค
และจำนวน replica ที่รันจริงแยกจาก JSON; evaluator ไม่ได้อ่าน Railway/Supabase เอง.
ถ้าควบคุมสี่แท็บและเส้นทาง rollback ไม่ได้ให้หยุดก่อนสร้าง writer / Deploy.
