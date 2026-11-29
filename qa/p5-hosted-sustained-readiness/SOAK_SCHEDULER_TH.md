# P5: ประกอบ scheduler 100/25 สำหรับ soak (draft ยังไม่ Deploy)

นำ [ผล 100/25 ระยะสั้น](../p5-hosted-100-readiness/HOSTED_PASS_TH.md) และ [ผลจบเกม/จับคู่ใหม่บน Railway](NATURAL_HOSTED_PASS_TH.md) เป็นฐาน ไม่รัน hosted เดิมซ้ำ.

- QA-only package [`90b820e6`](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/90b820e65a557596097e67b3969e6659d3f50c0f) ตรึง `/private-sgsoak-dist`, bundle tree `3718cb8475ec186bdb90ac723c0871f969384c75`. ใช้ Free4 loop แบบเดินแต่ละห้องอิสระ, ห้องจบเริ่มใหม่บน socket เดิม, ติดตามผลทอย/ประชากร/latency แยกทุก 5 นาที, no retries, ล้าง socket เมื่อหมดเวลา. Hosted contract ตั้ง 60 นาทีและ cadence 5 s; fixture แบบลดเวลาต้องเป็น loopback; ไม่อ่านค่าลดเวลาจาก environment.
- ทดสอบ exact draft **Native 1/1** ด้วย 100 sockets / 25 ห้อง, duration 7.6 s / cadence 2.2 s เฉพาะในเครื่อง, 3 ตาต่อห้อง. 75 scheduled / 75 completed / 0 failed / 0 in-flight, ต่ำสุด 100 sockets / 25 active rooms ใน 4 samples, SQL receipts และ cap counter ตรง 75, ไม่มีคิว/relay ค้าง. หยุดสอง listener และ PG scope 0/0/0. เวลาพร้อม 2,050 ms; p95/p99 เป็นเพดาน bucket 400/400 ms, max 335 ms (75 ตัวอย่าง). [ผล JSON](soak-scheduler-result.json)
- แยก DB scope 100 ผู้เล่น / 25 ห้อง active / 500 ห้องสะสม / 18,000 receipts, valid-until ~69 นาที. ไม่รับเงินจริง ไม่แตะ Production, Supabase หรือ Railway ในรอบนี้; UI v12 ไม่เปลี่ยน. เพิ่ม **$0**.
- **ยังไม่ขอ Deploy:** Native รอบนี้ตรวจ scheduler/drain/รายงานกับ SQL แยก ไม่ได้วิ่ง 1h หรือเกิด rematch; ข้อพิสูจน์ rematch ยังมาจากรอบ hosted 8/2 และ native turnover 100/25 ที่ผ่านมา. ก่อน pin รุ่นส่งใช้งาน ยังต้องเชื่อม [readback ห้องค้าง](ROOM_HEALTH_TH.md) กับ watchdog นอก runner และเติม planned reconnect/skip ในแพ็กเกจนี้ตาม Master Plan. ห้ามถือว่าทดสอบ 10K แล้ว.
- P0–P6 โค้ด/ทดสอบ/พร้อมเปิดจริง **100/100/n/a, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0** รวม **79.20/87.35/55.37**.

ทำซ้ำจาก QA checkout ด้วย `PGBIN` PostgreSQL 17 และ `NODE_PATH` dependencies ตรึงรุ่น: `bash qa/p5-private-sgsoak/test/run.sh`.
