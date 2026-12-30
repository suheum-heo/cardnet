async function boot() {
  const go = new Go();
  const response = await fetch("./cardnet.wasm");
  const { instance } = await WebAssembly.instantiate(
    await response.arrayBuffer(),
    go.importObject,
  );
  go.run(instance);
  window.demoRequest = async (path, opts = {}) => {
    const data = window.cardnet(
      path,
      opts.body || "",
      opts.headers?.["Idempotency-Key"] || "",
    );
    return new Response(data, { status: data.startsWith("{") ? 200 : 409 });
  };
  setInterval(() => window.cardnet("/tick"), 3000);
  await import("./ui.js");
}
boot().catch(
  () =>
    (document.getElementById("root").textContent =
      "The simulator could not start. Reload to try again."),
);
