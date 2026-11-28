# P5: แผนตรวจรับ Staging และ rollback (ยังไม่ใช่คำสั่ง deploy)

## สถานะตั้งต้นที่อ่านจริง 28 พ.ย. 2026
- Railway environment `staging` service เดิมเท่านั้น: deployment `0b747042-0947-4e16-8bea-5a644f5f15b8`, commit `56e41aa8b6d70fc024e59d97bcad47de6a558f88`, SUCCESS, 1 replica (iad), ไม่มี pending patch และ rollback ได้. ต้องตรวจซ้ำก่อนดำเนินการ; ไม่ Redeploy desired config เก่าที่เคยใช้ archive QA.
- Supabase Staging แยก `tpwmcozkzlvolehozzri`, PostgreSQL 17.12, 0 playing, ledger 3 แถวรวม 70 คะแนน, 0 archives, ไม่มี `qa_durable_match`/`qa_roll_relay`. ไม่ใช้บัญชีจริงนอกกลุ่ม QA, ห้อง/คะแนนเดิม, non-Staging DB, Production หรือเงินจริง.
- Branch ปัจจุบันเปิด shared queue, room feed และ mailbox ด้วย preload เฉพาะ loopback. **ไม่ใช่ artifact ที่ deploy เพื่อทดสอบหลาย replica ได้** และห้ามใช้ preload หรือ SQL fixture บน hosted.

## ต้องผ่านก่อนขออนุมัติขอบเขต hosted
1. สร้าง hosted acceptance profile แยก: exact service/environment/project refs, idle/compatible-schema guard, bounded lease/poll/start budget และค่าใช้จ่ายจาก Dashboard ณ เวลานั้น, cutoff และ kill switch, allowlist เฉพาะ testers ที่อนุมัติ (ไม่ใช้ synthetic auth preload), แยก namespace/role แบบ private และ TLS, ไม่มี browser grants. แยกโหมด QA ออกจาก baseline และห้าม allocator เก่ากับใหม่เขียนห้องพร้อมกัน. Default off. ไม่มี auto-upgrade หรือ auto-scale ตกทอด.
2. ทดสอบฐาน local และ negative startup: project/binding/role/clock/cutoff ผิดต้อง fail closed; auth deny, revocation, ดูแล queue/mailbox retention, rollout/drain และทดสอบ rollback ให้เห็นไม่มีสิทธิ์หรือข้อมูลค้าง. พิสูจน์วิธีแยก replica และตรวจจริงว่า 2+2 sockets ไปคนละ replica ด้วยสัญญาณฝั่ง operator ที่ไม่รั่ว token หรือ UID.
3. เสนอ exact SHA/migration digest, แผนถอย, ระยะเวลาสูงสุด, ขนาดและวงเงินที่วัดได้ ให้เจ้าของและ Railway อนุมัติ ก่อน apply, deploy, เพิ่ม replica หรือโหลด. ถ้าเครื่องมือยืนยันปลายทาง/วงเงินไม่ได้ ให้หยุดที่ local. เริ่ม **4 QA sockets** ก่อน; ผล 100 local ไม่อนุญาต 100 hosted โดยอัตโนมัติ.

## การเฝ้าระวังและหยุด
- ก่อนเริ่มเก็บ baseline hash/deployment/replicas, database scopes/counts และ read-only fingerprint. รันทดสอบ 2+2, ครบสี่ seat, roll/skip/กลับห้อง. ตรวจ monotonic revision, congruent roll receipts, timeout ownership, lock/connection budget, auth reject, error/spend/cutoff. Abort หาก exact scope ไม่ตรง, health ไม่พร้อม, revision/receipt แตก, ข้อมูลนอก QA ขยับ, หรือวัด latency/error/spend ไม่ได้. ไม่ใช้โหลดเพื่อหลบข้อจำกัด.
- เลิก admission และให้ cutoff ปิด roll/queue; คืน Railway build+runtime variables จาก baseline verified, คืน 1 replica, ปิด desired QA flags แบบไม่ deploy ซ้ำ, revoke/expire QA writer credentials ก่อนล้าง. ตรวจ health และ target ของ Auth, no pending patch, exact SHA, candidate drained.
- ล้างเฉพาะ schema/role/fixture ที่จด token/namespace ไว้ โดย migration exact scope และระบบยืนยันตามจำเป็น; ไม่ใช้ broad cleanup หรือแตะ ledger เดิม. เทียบ baseline ด้วย readback, เก็บ status/ผลทดสอบ/cost ที่วัดได้และ rollback receipt ใน GitHub. ถ้าล้างไม่ครบให้สรุปสิ่งที่ยังค้างและคงสิทธิ์ QA ปิด.
