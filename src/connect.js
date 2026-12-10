// What: logic of the connect window (address + token form).
// Why:  the window has no Node access; it talks to the main process only through window.samvadaApp (preload).
// How:  fill in the last address and error, submit, show the error or let the main process open the UI.
/* global window, document */
(async () => {
  const $ = (id) => document.getElementById(id);
  const init = await window.samvadaApp.initial();
  $("url").value = init.url || "";
  $("error").textContent = init.error || "";
  if (!init.canStoreToken) {
    $("remember").checked = false;
    $("remember").disabled = true;
    $("rememberText").textContent = "Token cannot be remembered here (no system keyring); it is asked again next time.";
  }
  $("url").focus();
  $("local").addEventListener("click", async () => {
    $("go").disabled = $("local").disabled = true;
    $("error").textContent = "Starting the local core (the first start can take a minute)…";
    try {
      const r = await window.samvadaApp.startLocal();
      $("error").textContent = r.error || "";
    } catch (err) {
      $("error").textContent = String(err);
    } finally {
      $("go").disabled = $("local").disabled = false;
    }
  });
  $("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("go").disabled = true;
    $("error").textContent = "Connecting…";
    try {
      const r = await window.samvadaApp.connect({ url: $("url").value, token: $("token").value, remember: $("remember").checked });
      $("error").textContent = r.error || "";
    } catch (err) {
      $("error").textContent = String(err);
    } finally {
      $("go").disabled = false;
    }
  });
})();
