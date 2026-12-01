# Hybrid QA — ยืนยัน Host สร้างและส่ง ICE ผ่านระบบเกมจริงในแล็บ

ต่อจาก `b17e5be9fd5ca4edf4e71c8cda19c40b9baddce5`. Chromium ในแล็บส่ง SDP ได้แต่ไม่สร้าง ICE candidate ในเวลาที่วัด. ไม่เปลี่ยน browser flags เพื่อข้ามสภาพแวดล้อม; ใช้ Host แบบ native werift ที่ใช้ UDP loopback ได้เป็นตัวเทียบ. ใช้ QA server, HTTPS admission, WSS signaling, pair-generation guard, TCP/TLS จริง และ WebRTC ICE/DTLS/SCTP จริงระหว่างสอง peer. WSS ยังคงรับคำสั่งทอยและออกใบผลตาที่ลงลายเซ็น; Host ไม่ออกคะแนนเอง. จุดทดสอบแยกจาก Docker deploy และ UI v12.

## ผลที่วัด
- Host สร้าง ICE candidate 1; signaling ตอบรับ 1; ปลายทางนำ candidate ของ Host ไปใช้ 1. ฝั่งตอบกลับก็สร้าง 1, ตอบรับ 1 และ Host นำไปใช้ 1. Offer/answer จริง 2 ข้อความรวม.
- DataChannel เปิด ~379.5 ms นับจากเริ่ม fixture (รวม admit/ตั้งห้อง; ไม่ใช่ latency มือถือ).
- ฝั่ง peer ได้ notice อย่างเดียวทาง WebSocket (ไม่มี packet) และได้รับ signed receipt **83 ไบต์** ผ่าน DataChannel, ตรวจลายเซ็นและคำนวณกระดานตรงกับ authority ที่ revision 1. อีก 2 ที่นั่งยังได้ WebSocket fallback พร้อม packet; ไม่ต้อง repair และเซิร์ฟเวอร์บันทึกทอย 1 ครั้ง. ถือว่าผ่านเกณฑ์ Host สร้าง/ส่งและเกมเล่นข้าม P2P **บน loopback**.
- รัน `bash native-host-gate.sh` ใน QA ด้วย Node, openssl และ dependency ws/werift ที่มีอยู่ กำหนด `LUCKY_RULES_PATH` ไป backend rules ที่ pin ไว้; optional `LUCKY_WS_PATH`, `LUCKY_WERIFT_PATH` สำหรับที่ติดตั้งแยก. ไม่บันทึกค่า candidate ดิบหรือรหัสห้อง. ไม่มี STUN/TURN/อินเทอร์เน็ตภายนอกในเทสต์, ไม่ deploy, ไม่ใช้ Supabase. เพิ่ม $0.
- ไม่ทวนการกลับเข้าห้องบนมือถือจริงหรือ 12/12 เดิม; รักษาหลักฐานเดิม ไม่เปลี่ยนสิ่งที่เคยทดสอบผ่าน.

## เกณฑ์ภาคสนามที่ยังเหลือ
ยืนยัน Host ที่จะใช้จริงกับ STUN และ peer ที่ควบคุมได้บนคนละเครือข่ายก่อนนัดผู้ใช้. ต้องเห็น candidate ถูกส่งและปลายทางใช้ได้ จากนั้นต้องมี signed P2P receipt พร้อมเก็บการทำงาน WSS สำรอง. Native loopback ไม่ยืนยัน browser Host ภาคสนามหรือความสามารถทะลุ NAT. ยังไม่เปิดเครื่อง ไม่เรียกผู้ใช้กลับมาทดสอบ และไม่เพิ่มวงเงินใหม่. 10,000 CCU ตลอด 24 ชั่วโมง/฿447 ยังไม่ยืนยัน.

P0–P6 (โค้ด/ทดสอบ/พร้อมจริง %) คงเดิม 100/100/N/A, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0; รวม 79.20/87.35/55.37.
