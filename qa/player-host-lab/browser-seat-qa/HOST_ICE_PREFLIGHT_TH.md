# Hybrid QA — แยกปัญหาฝั่ง Host กับเส้นทางมือถือ

ใช้หลักฐานเดิม: Android หลังเน็ตขาดกลับเองและทอยต่อบน Railway ได้; ตัวอย่างรอบนั้น WSS verified 36, P2P 0. มือถือมี srflx และไม่มี remote candidate ใน export ณ เวลาที่เก็บ. ไม่มี trace ฝั่ง Host จริงจากรอบนั้น จึงยังไม่สรุปเครือข่ายมือถือหรือบริการ STUN.

## งานที่แก้
- นับ candidate จริงที่ browser สร้าง, ฝั่ง signaling ตอบรับ, และที่ปลายทางนำไปใช้ แยกกันต่อ peer. หาก ICE เลือกเส้นทางได้ เก็บเฉพาะประเภท local/remote ที่เลือกจาก WebRTC stats; ไม่เก็บ IP, SDP, candidate ดิบหรือ STUN URL. ไม่เพิ่มการส่ง metrics ไป Railway/Supabase.
- แก้ end-of-candidates แบบมีขอบเขต (candidate string ว่าง): ส่งพร้อม sdpMid/index/ICE generation เดิม ไม่แปลงเป็น global null ก่อนเวลา. กำจัด end ซ้ำและคง compatibility กับ runtime ที่ให้ global null อย่างเดียว. ตาม [W3C WebRTC](https://www.w3.org/TR/webrtc/) / [RFC 8838](https://www.rfc-editor.org/rfc/rfc8838.html). ไม่เปลี่ยนการทอย คะแนน หรือเส้นทาง WSS สำรอง.

## ผลที่วัดได้
- Signaling/Trickle tests 12/12 รวม marker เฉพาะ transport และทดสอบไม่ให้ปิดเส้นทางอื่น.
- Preflight Chromium ในเครื่อง: Host ส่ง offer 3 และรับ answer 3, server รับ signaling frames 6, ICE frames 0 หลังเวลาสังเกต 3.2 s, ทั้งสามลิงก์ยัง gathering/new ไม่มี candidate/คู่ที่เลือก. แล็บนี้ไม่ใช้ STUN หรือเครือข่ายข้างนอก; ในสภาพแวดล้อมนี้เคยตรวจว่า interface enumeration ถูกปฏิเสธ. เป็นหลักฐานว่า Host ในแล็บชนข้อจำกัดที่ขั้น candidate ไม่ใช่ขั้น offer/answer; ไม่ใช่หลักฐานว่า cloud browser ที่ใช้รอบ Railway เป็นสภาพแวดล้อมเดียวกัน.
- Native werift loopback ใช้ signaling helper เดียวกัน: ส่ง candidate หลัง SDP 2 ฝั่งและ end 2, DataChannel รับข้อความจริง ~413 ms รวม delay 150 ms ที่ฉีด; ไม่ใช่ RTT บนเครือข่ายมือถือ. เป็น control ว่า code path ไม่ได้ปิด P2P ทุกสภาพแวดล้อม.
- ทดสอบผลกระทบเฉพาะ protocol ใหม่ต่อ WSS เมื่อ Host ค้าง: 4 ตา, rev 4 ตรงกัน, verified 14 (13 push + 1 repair), ไม่มีผลขาด, migrate 1. ไม่รัน mobile reconnect เดิมซ้ำ. เพิ่ม $0, ไม่ deploy/ใช้ Supabase/แตะ UI v12/main/Production/เงินจริง.

## ทางถัดไป
1. คัด Host ทดสอบที่มี candidate ได้จริงจาก trace สองฝั่งก่อนดึงมือถือเข้ารอบใหม่; เกณฑ์ขั้นต้นต้องเห็น Host สร้างและ signaling ยืนยัน candidate อย่างน้อย 1 และอีกฝั่งนำไปใช้ได้ ไม่ถือ offer/answer อย่างเดียวว่าผ่าน.
2. จากนั้นทดสอบ signed gameplay receipt ทาง DataChannel บนเครือข่ายจริง; หากคู่ที่เลือกไม่มีหรือ channel ไม่เปิด ให้ WSS ทำงานต่อ. ไม่เพิ่ม TURN/บริการเสียเงินหรือเปิด Railway โดยไม่มีขอบเขตอนุมัติ.
3. ใช้ [WSS-only ฿693–748](../v3/WSS_COST_GUARD_TH.md) เป็นกรณีทดสอบต้นทุน ไม่ใช่ยอดจริง และไม่ลด fallback เพื่อกดงบ ฿447.

P0–P6 (โค้ด/ทดสอบ/พร้อมจริง %) คงเดิม 100/100/N/A, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0; รวม 79.20/87.35/55.37. 10,000 CCU ตลอด 24h ยังไม่ยืนยัน.
