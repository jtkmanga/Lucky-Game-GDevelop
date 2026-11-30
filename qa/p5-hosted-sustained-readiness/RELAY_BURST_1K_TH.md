# P5: คิวทอยข้าม listener ขณะเปิดห้องใหม่

ซ้อมออฟไลน์ด้วย callback จริงจาก [รุ่น 67f8d64c](https://github.com/jtkmanga/Lucky-Game-GDevelop/blob/67f8d64ca94522d61db7fbedd3684d545a08f18f/private-sgsoak-dist/backend/railway/secure-server.cjs#L474-L496), timer, การเลือกคำสั่ง และเวลาทำเทิร์นจำลอง. รุ่นเดิม refresh การพร้อมเริ่มห้องก่อนดึงคำสั่งได้สูงสุด 16 รายการเรียงตาม room ID, ทำทีละรายการและค่อยรอ 100 ms อีกรอบ.

- 63 คำสั่งพร้อมกัน, turn 20/50/100 ms: เสร็จตัวท้ายที่ 1,660/3,550/6,700 ms หลังเริ่ม; ช่วงห่างสูงสุดระหว่างการเรียก refresh 420/900/1,700 ms.
- สมมติ turn 175 ms, forming 120 ms และ query 40 ms ต่อ poll: ช่วงห่างระหว่างการเรียก refresh ขยายเป็น 3,060 ms เทียบกับ 960 ms หากทยอยส่งทุก 250 ms. เทียบกับ readiness TTL 3 วินาทีเพื่อชี้จุดวัด ไม่ใช่ผลว่า TTL หมดจริง เพราะต้องวัดเวลาที่ DB ต่ออายุสำเร็จและเวลาที่เหลือจริง.
- Mock เลือกครบ 16 ก่อน deadline แต่รายการแรกถือ callback 150 ms; อีก 15 ถึงขั้น advance หลัง deadline. ไม่ได้รัน SQL หรือบันทึก timeout จริงในโมเดล.

รันซ้ำด้วย `node qa/p5-hosted-sustained-readiness/operator/relay-burst-model.cjs /path/to/pinned/secure-server.cjs` ใช้ไฟล์จาก commit เดิมที่เชื่อถือได้เท่านั้น. รอบถัดไปใน fixture แยก จำลอง 30 และ 63 ห้องให้ owner เดียว ทั้งส่งพร้อมและทยอย พร้อมห้องกำลังเริ่มและคำสั่งใกล้หมดเวลา. เก็บ offer → selection → advance → durable commit → state ครบสี่ที่นั่ง รวมถึง refresh สำเร็จ, TTL ที่เหลือ, เวลา first clock, empty polls, backlog และ timeout. คง epoch/UID/generation, deadline และข้อกำหนด revision/receipt/award ไม่ซ้ำ. แยกจาก [งานวัด receipt lock เดิม](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/ee6119957efe5091c41bf79d07020f27bf8aae0e).

ไม่ได้เปิด Railway แก้ฐานข้อมูล เปลี่ยน UI หรือเพิ่มค่าใช้จ่าย/ความพร้อมเปิดจริง ผล 100 คนยังคงเดิม.
