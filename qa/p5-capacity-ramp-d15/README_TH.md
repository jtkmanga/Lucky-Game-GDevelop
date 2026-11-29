# P5: คุม 20→100 ก่อนเปิด WebSocket (เฉพาะ loopback)

นี่คือ QA ของ **127.0.0.1 เท่านั้น** ไม่ใช่ hosted runner. งาน paced เดิมเปิด 100 สายก่อนทยอยส่ง join; ชุดนี้คุมจำนวนสายตั้งแต่ก่อน handshake.

- จองช่องก่อนสร้าง WebSocket และใช้เพดานเดียวกันกับทั้งสอง listener. นับ CONNECTING, OPEN และ CLOSING; คืนช่องเมื่อได้รับ close เท่านั้น. แยกจำนวนเริ่มต่อ/เคยเปิดเป็นตัวนับสะสม ออกจากจำนวนเปิดอยู่/ยืนยันผู้เล่น/ห้องพร้อม ณ ขณะนั้น.
- เริ่มที่ 20; ต้องมี 20 สายเปิดและยืนยันตัวตน และ 5 ห้องเต็มก่อนยกเป็น 100. ใน integration ใช้ packet `state/start` พร้อม deadline ที่ยังไม่ผ่าน และเทียบ UID ที่นั่งจากห้อง `playing` จริงใน PostgreSQL ก่อนนับเป็นพร้อม. ไม่มี WebSocket ครั้งที่ 21 ก่อนยกเพดาน หรือครั้งที่ 101 เมื่อเต็ม. Test แยกยืนยันการแบ่ง 10+10 ข้าม listener ภายใต้เพดานเดียว, การปฏิเสธ URL นอก loopback, duplicate evidence และการถือช่องไว้ระหว่างปิด.
- เวลาห้องพร้อมรายงาน n, p50, p95, max. n=5 หรือ 25 ทำให้ nearest-rank p99 เท่ากับ max จึงไม่ใช้เป็น production-tail estimate. ไม่นับสี่หน้าจอเป็นสี่ห้องอิสระ.
- [ผลและวิธีรันกับเกม](../P5_PACED100_INTEGRATION_TH.md). Test controller แยก: `NODE_PATH="$PWD/railway-runtime/node_modules" node --test qa/p5-capacity-ramp-d15/capacity-ramp.test.cjs`. ไม่เปิด Codespaces/ไม่ Deploy/ไม่เพิ่มค่าใช้จ่าย.
