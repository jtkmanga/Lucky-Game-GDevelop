# Hybrid QA — สร้างเส้นทาง P2P ใหม่หลังกลับเข้าที่นั่ง

ฐาน `d76777c7523e3ed2105ead6543986a44167050dc` และ [หลักฐานมือถือ Railway](RAILWAY_MOBILE_RESUME_20261201_TH.md): WSS ยืนยัน 12 ครั้ง, P2P 0 ในชุดสี่ตาแรก. ไม่มี ICE telemetry ในรอบนั้น จึงยังระบุไม่ได้ว่าติด STUN, NAT/UDP, ข้อจำกัดฝั่งเบราว์เซอร์คลาวด์ หรือสาเหตุอื่น; ปัญหาด้านล่างเกิดหลังกลับเข้าที่นั่งและไม่ได้อธิบายผล 0 ก่อนสลับเครือข่าย.

## แก้
- จากโค้ดเดิม Host เริ่มเจรจาเพียงครั้งเดียวต่อ host epoch. ผู้เล่นที่ต่อ WSS กลับมี PeerConnection ใหม่ แต่ไม่ได้ offer ใหม่เมื่อ Host ไม่เปลี่ยน.
- ใช้ลำดับ socket ของผู้เล่นทั้งสองร่วมกับ epoch สำหรับ offer/answer/ICE/readiness. เมื่อการกลับเข้าที่นั่งสำเร็จ Host ทิ้ง link เก่าของที่นั่งนั้นแล้วส่ง offer ใหม่; ถ้า Host เองกลับเข้ามา จะต่อกับ peers ใหม่. ข้อความจาก socket/epoch เก่าไม่ทำให้ link ปัจจุบันกลับไปใช้เส้นทางเดิม. เมื่อยังไม่มี DataChannel เปิดพร้อม ICE connected/completed ให้ WSS เดินเกมได้ทันที; กติกา/คะแนนและการไม่ทอยซ้ำไม่เปลี่ยน.
- Export หน้าทดสอบเก็บจำนวน offer/answer/rebind, สถานะ ICE/DataChannel, ประเภท candidate (host/srflx/prflx/relay) และรหัส error แบบตัวเลข. ไม่ส่ง telemetry เพิ่มไป Supabase/เซิร์ฟเวอร์ ไม่เก็บ SDP, candidate ดิบ, IP, URL STUN หรือรหัสเชิญ. เก็บสถานะ link ปัจจุบัน ณ เวลาส่งออก จึงให้เก็บก่อนสลับเน็ตและหลังกลับแยกกัน. ใช้ STUN เดิม ไม่เปิด TURN. อิง [WebRTC spec](https://www.w3.org/TR/webrtc/) และ [ICE STUN/TURN](https://www.rfc-editor.org/rfc/rfc8445.html).

## หลักฐาน
- Unit signaling/trickle/diagnostics 11/11.
- Chromium 4 seats: ขวาง WSS ของที่นั่ง 4 นาน 8.5 s (ปฏิเสธ 4 ครั้ง); กลับที่นั่งเดิมและรับ offer/ตอบ answer 1 ครั้งใน epoch 1 โดยยังเป็น Host เดิม. Host เห็น rebind 1, offer/answer อย่างละ 4 รวม 3 ตั้งต้น; เล่นครบ 4 ตา สถานะตรง rev 4, WSS verified 13 จากช่วงที่สังเกต; แยกช่วงข้าม offline 1 และไม่มีทอยซ้ำ. สถานะตรงใน 8.571 s รวม blackout. Chromium fixture ไม่มี STUN และยังไม่มี P2P payload ยืนยัน.
- WebRTC DataChannel จริงผ่านใน werift loopback: ส่ง candidate หลัง SDP, payload ข้ามถึงปลายทาง ~462 ms รวมเวลาหน่วงที่ฉีด 150 ms; ไม่ใช่ RTT บนมือถือ และไม่ใช่ผลทดสอบ STUN/เครือข่ายภายนอก.
- ค่าใช้จ่ายเพิ่ม $0, ไม่ deploy/ใช้ Supabase/แตะ UI v12/main/Production/เงินจริง. P0–P6 (โค้ด/ทดสอบ/พร้อมจริง %) คงเดิม 100/100/N/A, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0; รวม 79.20/87.35/55.37. ยังไม่ยืนยัน 10,000 CCU ตลอด 24 ชม. หรือ 447 บาท/เดือน.

## ตรวจรับที่เหลือ
ใช้มือถือ 1 เครื่อง + เบราว์เซอร์ควบคุม 3 เครื่องบน Railway Singapore instance เดียว. เก็บ export ก่อนและหลังโหมดเครื่องบิน ~8 วินาทีบนมือถือ; เกณฑ์กลับที่นั่งเดิมและทอยตาถัดไปได้โดยไม่กดเชื่อมต่อเอง, revision ไม่ย้อนและไม่ทอยซ้ำ. แยกกรณี offer/answer ไม่ครบ, ไม่มี candidate, มี srflx แต่ ICE ไม่ถึง connected, ICE ผ่านแต่ DataChannel ไม่เปิด, หรือ channel เปิดแต่ไม่มี signed receipt. ถ้ายังไม่พบ direct receipt ให้รายงาน WSS เป็นเส้นทางที่ยืนยันเท่านั้น ไม่ฟันธงเครือข่ายจากมือถือหนึ่งเครื่อง.
