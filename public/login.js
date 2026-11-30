document.getElementById("login").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const err = document.getElementById("err");
  err.textContent = "";
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: f.get("username"), password: f.get("password") }),
  });
  if (res.ok) location.href = "/";
  else err.textContent = (await res.json().catch(() => ({}))).error || "Đăng nhập thất bại";
});
