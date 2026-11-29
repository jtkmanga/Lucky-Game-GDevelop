# P5: runner จริง + PG17 hard cap + independent supervisor

- **ผ่าน Native 1/1** ใน 3778 ms เวลารันเคสรวม setup/shutdown, ไม่ใช่ latency ผู้เล่น. ใช้ 8 ผู้เล่นจำลอง, 2 WebSocket listeners, 2 ห้องเริ่มต้น, 1 rematch, บันทึก win +10 ครั้งเดียว. ใช้ near-finish fixture ไม่ใช่เล่นเต็มเกมตามธรรมชาติ.
- เริ่ม supervisor ก่อนตาแรก รับ client telemetry ผ่าน IPC ที่ประทับเวลาใน process แม่ และอ่าน aggregate จาก PostgreSQL ผ่านคนละ connection. Database hard cap เทสต์ 3 receipts: table counter ล็อกแถวและอัปเดตจาก AFTER INSERT ภายใน transaction เดียวกับ turn. เมื่อถึงเพดาน ฐานปฏิเสธการทอยใหม่ของทั้งสองห้อง (2× P5115); ไม่มี revision หรือ receipt ที่ 4. Supervisor อ่านค่า 3 และหยุด **traffic child จริง** เมื่อเกมไม่เดินต่อ แม้ 8 sockets ยังอยู่, ยืนยัน exit 0. ไม่ได้อาศัย client แจ้งว่าจบรอบ.
- แก้ลำดับเริ่ม sampling: telemetry ชิ้นแรกที่มาก่อนนาฬิกาเริ่มเคยถูก gate ปฏิเสธตามที่ออกแบบ; ให้รับ heartbeat ใหม่ในรอบ sample. ตั้ง quiet window ใน fixture ยาวพอเก็บคำตอบปฏิเสธ ไม่ใช่เปลี่ยน threshold 1h.
- หยุด listeners ทั้งคู่และ cleanup schema/role/session 0/0/0. เพิ่ม **$0**. ไม่มี hosted deploy, ไม่แตะ Production, UI v12, Supabase หรือเงินจริง. [หลักฐาน JSON](integrated-result.json).
- P0–P6 โค้ด/ทดสอบ/พร้อมเปิดจริง **100/100/n/a, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0** รวม **79.20/87.35/55.37**. 1h/6h/24h/10K ยังไม่รัน.

ทำซ้ำด้วย env จาก [native rematch](REMATCH_NATIVE_TH.md) และ `LUCKY_REHEARSAL_MODE=integrated bash qa/p5-hosted-sustained-readiness/rematch-native/verify-local.sh`.

## ถัดไป
สร้าง runner ที่ใช้ลูกเต๋าจริงและหมุนห้องตามผลเกม พร้อมพิสูจน์ provider-stop เมื่อ runner หลุด และตรวจ timeout/เพดาน locker ที่ขนาดทดสอบ ก่อน pin ผู้สมัคร 1h และขอวงเงินใหม่. Trigger แบบแถวเดียวใช้ใน QA เท่านั้น: อาจเพิ่มการรอ lock จึงไม่ใช้ใน Production หรือสรุป throughput 10K จากผลนี้.
