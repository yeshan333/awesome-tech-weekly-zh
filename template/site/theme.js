// Reserve the interactive layout before the first paint.
document.documentElement.classList.add("js");
try {
  const preference = localStorage.getItem("weekly-theme");
  document.documentElement.dataset.theme =
    preference === "dark" || preference === "light" ? preference : "light";
} catch {
  document.documentElement.dataset.theme = "light";
}
