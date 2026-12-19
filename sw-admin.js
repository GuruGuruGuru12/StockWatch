// Service worker del panel: muestra el aviso de pedido nuevo y al tocarlo abre el panel.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "Pedido nuevo", {
    body: d.body || "", icon: "img/apple-touch-icon.png", tag: d.tag, data: { url: "admin.html" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const ws = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const w = ws.find((c) => new URL(c.url).pathname.endsWith("/admin.html"));
    if (w) return w.focus();
    await self.clients.openWindow(e.notification.data?.url || "admin.html");
  })());
});
