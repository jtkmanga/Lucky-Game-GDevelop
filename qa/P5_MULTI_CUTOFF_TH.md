# P5: ซ้อมปิดรับผู้เล่นและปิดสิทธิ์เขียนพร้อมกันสำหรับ Free4 ห้าห้อง

**ผ่าน 3/3 ในเครื่อง.** ใช้ runtime `ac871876e45b3885de3ee8f6719e414c5073c5b8` เดิม, Node 24.22.3, PostgreSQL 17.12 ชั่วคราว, 2 listeners บน loopback, 20 UID จำลอง, หน่วงตอบ SQL ฝั่งไคลเอนต์ 3ms. ใช้ shared queue, WebSocket และ game commit ของเกมจริง ไม่เปลี่ยน source runtime, ไม่ใช้ Google/มือถือ/WAN/Session Pooler จริง.

- ทุกรอบ **20 สาย / 5 ห้อง / 20 receipts / 80 state packets**; ตรวจ UID ตรงกับที่นั่งในฐาน, witness ห้องนอกขอบเขตไม่ปรากฏกับ writer, ไม่มีคะแนนถูกเขียน. ฐานจำกัด roster, room slots และการมองเห็นด้วย private marker และ restrictive policies; การใช้ UID ที่จัดห้องแล้วเปิดห้องซ้ำถูกปฏิเสธ. การพิสูจน์เพดานห้องที่ 6 แยกไว้ใน [DB harness เดิม](./p5-multi-writer-d15/README_TH.md).
- จากส่ง join ระลอกเดียวถึงรับครบทุกที่นั่ง **525–652ms**; ทอย→state ครบแต่ละห้อง p95 **253–255ms** (n=20 room-turns ต่อรอบ, max 255ms). ไม่ใช่ benchmark การเปิดไซต์หรือ SLA.
- DB กำหนดจุดหยุดรับและเวลาหมดอายุห่างกัน **2.0s** (งบธุรกรรม 1.2s + เผื่อ 0.8s ใน fixture). timer ในแต่ละ worker เรียก native shutdown ไม่ขึ้นกับ runner ส่ง stop: ปิดทุกสายด้วย 1001 ภายใน **7–32ms หลังจุดหยุดรับ**, ทั้งสอง listener หยุดและปฏิเสธ handshake ใหม่. connection ทดสอบแยกที่ยังเปิดอยู่ยืนยัน DB ปฏิเสธ INSERT ใหม่ทั้งขณะ drain และหลัง expiry; หลัง expiry มองไม่เห็นห้องผ่าน writer. ไม่มี receipt เพิ่ม. ตัด NOLOGIN/ปิด connection และล้างเฉพาะห้าห้อง: sessions/receipts/seats/waiting/relay ค้าง **0**, sentinel ไม่เปลี่ยน; disposable cluster และ scratch ถูกถอด.
- Runtime timer ในเครื่องไม่ได้พิสูจน์ shutdown เมื่อ worker ค้างทั้ง process, ไม่ใช่ watchdog สำหรับ hosted; role ยังเป็น runtime lab ซึ่งมีสิทธิ์ที่สืบทอดแบบ fixture จึง **ห้าม** ใช้ SQL นี้กับฐาน managed. ระหว่าง drain การปรับข้อมูลที่เช็ค WITH CHECK ถูกจำกัด; ไม่ได้อ้างว่าปิด DML ทุกชนิดที่จุดนั้น. PostgreSQL transaction timeout จากรอบก่อนเป็นชั้นเสริมสำหรับธุรกรรมค้าง ไม่ใช่ absolute cutoff ของทุก session.
- ไม่มี Deploy / ไม่มีแก้ UI v12, main, Railway, Supabase, Production หรือเงินจริง. **ค่าใช้จ่ายเพิ่ม $0**, readiness **79.20% โค้ด / 87.35% ทดสอบ / 55.37% พร้อมจริง** คงเดิม. [ผลแยกรอบ](./P5_MULTI_CUTOFF_RESULTS.json).

## ทำซ้ำ

ใช้ disposable checkout ของ exact runtime ที่เตรียม lockfile แล้ว คัดลอก `qa/p5-capacity-ramp-d15/` จาก branch หลักฐาน. ตรวจ `git apply --check` และ apply patch ตามลำดับ: `P5_PACED100_QA.patch`, `P5_PACED100_INTEGRATION_QA.patch`, `P5_RUNNER_LOSS_QA.patch`, `P5_MULTI_CUTOFF_QA.patch`. ทวน apply และ byte comparison แล้ว. สคริปต์สร้างและปิด PostgreSQL ใหม่เอง:
```sh
PGBIN=/path/to/pg17/bin NODE_PATH="$PWD/railway-runtime/node_modules" \
  LUCKY_QA_QUEUE_CASE=multi-cutoff LUCKY_QA_RX_MS=3 bash qa/p5-queue-int-d15/run-local.sh
```

## จุดตรวจถัดไป

ทดสอบ watchdog แยกเมื่อ worker ไม่ตอบและยืนยันว่าตัด route / session ได้โดยไม่พึ่ง worker หรือ runner. ก่อนเสนอรอบ hosted Singapore 20/5 ให้ล็อก deploy SHA, แยก private route และ DB scope, ยืนยัน session-timer ผ่าน Session Pooler ใหม่, ออกแบบ cutoff/rollback ที่รันจริงภายในวงเงินที่เจ้าของอนุมัติ. ยังไม่เริ่ม hosted หรือขยาย writer ห้องเดียวเดิม.

Regression หลังรวม patch: runner-loss 1/1 และชุด sync เดิม 4/4; ทดสอบคนละ disposable cluster.
