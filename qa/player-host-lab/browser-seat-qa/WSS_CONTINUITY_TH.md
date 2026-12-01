# Lucky Game: ให้ WebSocket เดินเกมระหว่าง Host P2P มีปัญหา

ต่อจาก [รอบมือถือจริง](RAILWAY_MOBILE_SMOKE_TH.md) ซึ่งเข้าและทอยได้ แต่มี Host สลับซ้ำ/ปุ่มทอยไม่พร้อม และข้อมูลเส้นทางไม่ครบ. รอบนี้ปรับเฉพาะ QA candidate แยกจาก UI v12/Production; ไม่ใช้ Railway หรือ Supabase จริง.

## แก้จุดที่ทำให้เกมสะดุด
- ยืนยันผลจากเซิร์ฟเวอร์เมื่อผู้เล่นที่มีสิทธิ์เดินตากด และ **ผลลงลายเซ็นกับข้อมูล revision/epoch มาจากการ commit เดียวกัน**. ส่ง notice/receipt ตามลำดับเดียวกับการประกาศ migration. คำขอ WSS จาก epoch เส้นทางก่อนหน้าเดินต่อได้เฉพาะ revision เดิม/ผู้เล่นที่มีตา/ห้องและ session เดิม โดยผลออกใน epoch ปัจจุบัน; คำขอซ้ำไม่มีทางเพิ่ม revision รอบเดียวกันสองครั้ง. ยังปฏิเสธเลขอนาคต ผิดตา หรือ quorum ไม่พอ.
- เมื่อไม่มี Host ที่ส่งตรงได้หรือผู้เล่นไม่มีหลักฐานว่า DataChannel เปิด ให้ server **ส่งผลลงลายเซ็นผ่าน WSS ทันที**; ไม่รอ ICE หรือไม่บังคับให้ย้าย Host ก่อน. ที่นั่งที่แจ้ง DataChannel พร้อมใน epoch ปัจจุบันเท่านั้นได้ช่วงรอ 240ms แล้วขอผลผ่าน WSS ถ้ายังขาด. ค่า route readiness ไม่ใช้ตัดสินคะแนนหรือสิทธิ์; ล้างเมื่อ epoch เปลี่ยน. เมื่อข้ามหลาย revision กู้ snapshot ฝั่ง authority โดยไม่ยอมให้เลขย้อนหลัง, แสดง snapshot แยกจาก P2P/WSS receipt.
- ยังต้องมีผู้เล่นเชื่อมต่อพอตาม quorum. การหลุดของทั้งห้องหรือขาด quorum ไม่อ้างว่าทอยต่อได้ทันที. ไม่ทดสอบความทนต่อ server restart, คะแนนจบเกม, Thai carrier, ICE หรือต้นทุนเปิดจริงซ้ำในรอบนี้.

## หลักฐานใหม่
- [14/14 checks](wss-continuity.tap) ครอบคลุมการส่ง WebSocket ทันทีเมื่อ Host/RTC ไม่พร้อม, การให้ grace เฉพาะ peer ที่พร้อม, stale epoch ที่ยังเป็นตาเดิม, duplicate prevention, เลขสถานะไม่ย้อน และการแยก snapshot.
- [Chromium 4 ที่นั่งด้วย HTTPS/WSS จริงบน loopback](wss-host-loss.jsonl) เล่น **4 ตา**, จงใจหยุดคำตอบระดับแอปของ Host ระหว่างตาที่ 2 แต่ WSS ยังอยู่. ย้าย Host 1 ครั้ง, ผลทั้งสี่ตรงกับ authority ที่ revision 4 และตำแหน่ง [3,3,3,3]. ตรวจรับ 14 signed WSS deliveries ในตัวนับผู้รับ (รวมช่วงที่ทั้งห้องใช้ WSS), 0 snapshot / 0 ขาดยืนยัน / 0 direct ในแล็บนี้. ช่วงตั้งแต่ runner กดจนทั้งสี่ UI ตรงกัน **113.5–132.0ms** รวมตัวทดสอบ/UI polling; ไม่ใช่ RTT หรือผลมือถือ.
- ค่าใช้จ่ายเพิ่ม **$0**. ไม่ Deploy, ไม่เปลี่ยน UI v12/main/Staging เดิม/Production, ไม่ใช้ Supabase หรือเงินจริง. P0–P6 โค้ด/ทดสอบ/พร้อมจริง 100/100/n/a, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0. รวม 79.20/87.35/55.37 คงเดิม. ยังไม่ได้ยืนยัน 10K/24h หรือ ฿447 ต่อเดือน.

ถัดไป: เก็บเวลา request→receipt ตอนซ่อมตาจริงแยกจาก push, เทียบ traffic JSON ของ QA กับเฟรม live แบบกระชับ และ pin candidate สำหรับรอบมือถือหลังมีขอบเขตและเวลาใช้งานใหม่. ไม่เริ่มวงเงินรอบก่อนใหม่เอง.

```sh
# Node 24, ws, Chromium; ต้องตั้ง LUCKY_RULES_PATH, LUCKY_WS_PATH, LUCKY_CHROMIUM
node --test route-meter.test.mjs delivery-route.test.mjs mobile-wss-quorum.test.mjs ../v2/host-authority.test.mjs
bash wss-host-loss-run.sh
```
