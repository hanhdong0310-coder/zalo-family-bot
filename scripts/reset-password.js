// Dùng khi quên mật khẩu: npm run reset-password
// Không xóa dữ liệu, chỉ đặt mật khẩu mới ngẫu nhiên và đăng xuất mọi phiên cũ.
import { initDb } from "../lib/db.js";
import { resetPassword, USERNAME } from "../lib/auth.js";

initDb();
const pw = resetPassword();
console.log(`\nĐã đặt lại mật khẩu.\n  Tên đăng nhập: ${USERNAME}\n  Mật khẩu mới:  ${pw}\nMật khẩu mới có hiệu lực ngay, mọi phiên đăng nhập cũ đã bị đăng xuất.\n`);
