# Zalo Family Bot

Trợ lý AI cho nhóm Zalo gia đình. **AI soạn sẵn câu trả lời, chị duyệt rồi mới gửi.**

## ⚠️ Đọc trước khi dùng
- Bot dùng thư viện **không chính thức** `zca-js`. Zalo có thể khóa nick. **Hãy thử bằng nick Zalo phụ trước.**
- Tin nhắn trong các cuộc chat chị cho phép sẽ được gửi tới nhà cung cấp AI (Groq, OpenAI, …). Hãy đọc điều khoản dữ liệu của họ.
- Chỉ chạy **một** bot cho mỗi nick. Mở Zalo Web hoặc Zalo PC cùng lúc có thể làm bot mất kết nối.
- Bot phải chạy trên máy tính đang bật. Tắt máy là bot dừng.

## Cài đặt (làm một lần)
1. Cài **Node.js 22 LTS** từ https://nodejs.org
2. Giải nén thư mục này, mở Terminal (Mac) hoặc PowerShell (Windows) trong thư mục đó, rồi chạy:
   ```
   npm install
   ```
3. Lấy API key miễn phí của Groq tại https://console.groq.com/keys (hoặc dùng nhà cung cấp khác có API tương thích OpenAI).

## Chạy
```
npm start
```
- Lần đầu chạy, màn hình sẽ in **mật khẩu quản trị**. Hãy ghi lại.
- Mở trình duyệt vào **http://127.0.0.1:3789** rồi đăng nhập bằng `admin` và mật khẩu vừa in.
- Quên mật khẩu: chạy `npm run reset-password`. Dữ liệu không bị mất.

## Các bước bật bot an toàn
1. **Tài khoản:** đổi sang mật khẩu của chị (tối thiểu 10 ký tự).
2. **Đăng nhập Zalo:** bấm "Tạo mã QR", rồi quét bằng app Zalo trên điện thoại (nick phụ).
3. **Cài đặt AI:** dán API key, bấm "Thử kết nối AI". Điền "Thông tin gia đình" và "Tên gọi" (ví dụ `chị Hai, Hanah`).
4. Chờ có tin nhắn mới. Các cuộc chat sẽ hiện ở mục **Cuộc chat**. Tick **Cho phép** cho nhóm gia đình.
5. Bấm **công tắc tổng** để BẬT.
6. Từ giờ, khi có người tag chị hoặc gọi đúng tên trong nhóm, AI sẽ soạn **nháp**. Chị sửa nếu cần rồi bấm Gửi.
7. Chỉ khi đã thấy AI soạn đúng nhiều lần, chị mới nên tick **Tự gửi** cho từng cuộc chat.

## Các lớp an toàn có sẵn
| Lớp | Mặc định |
|---|---|
| Công tắc tổng | TẮT |
| Cuộc chat được phép | Không cuộc nào (chị tự chọn) |
| Trong nhóm | Chỉ trả lời khi được tag, được quote tin, hoặc gọi đúng tên. Tag cả nhóm (@All) không tính |
| Gửi đi | Chỉ soạn nháp, chị duyệt. Tự gửi phải bật riêng cho từng cuộc chat |
| Giới hạn tốc độ | Mỗi cuộc chat tối đa 1 lần / 60 giây. Tổng tối đa 6 lần / phút. Chờ ngẫu nhiên 1–3 giây trước khi tự gửi |
| Tin của bot | Có tiền tố 🤖 để người nhà biết |
| AI trả lời lạ hoặc sai định dạng | Không gửi gì |
| Truy cập trang quản trị | Chỉ từ chính máy này (127.0.0.1). Cần mật khẩu. Kênh realtime cũng phải đăng nhập |
| Đoán mật khẩu | Sai 5 lần thì khóa 15 phút |
| API key | Không bao giờ gửi về trình duyệt |
| Nhật ký | Không ghi nội dung tin nhắn. Tự xóa sau 7 ngày |

## Dữ liệu nằm ở đâu
Thư mục `data/` gồm: phiên đăng nhập Zalo (`credentials.json`), cơ sở dữ liệu (`bot.db`) và khóa phiên. **Không chia sẻ thư mục này với ai.** Ai có file `credentials.json` là vào được Zalo của chị.

## Đổi cổng / mở cho máy khác
- Đổi cổng: đặt biến môi trường `PORT`, ví dụ trên Mac: `PORT=4000 npm start`.
- `HOST=0.0.0.0` cho phép máy khác cùng Wi-Fi truy cập. **Không khuyến khích**, vì kết nối là HTTP không mã hóa.

## Cho người phát triển
- `npm test`: 24 test (bộ lọc, giới hạn tốc độ, luồng nháp/tự gửi, đăng nhập, Socket.IO, che API key).
- Cấu trúc: `lib/policy.js` (quyết định có trả lời không), `lib/pipeline.js` (luồng xử lý tin), `lib/llm.js` (gọi AI), `lib/zalo.js` (kết nối Zalo), `lib/auth.js` (đăng nhập), `server.js`.
