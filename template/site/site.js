(() => {
  document
    .querySelectorAll(".featured-image[data-fallback]")
    .forEach((image) => {
      const useFallback = () => {
        const fallback = image.dataset.fallback;
        if (!fallback) return;
        delete image.dataset.fallback;
        image.removeAttribute("srcset");
        image.src = fallback;
      };
      image.addEventListener("error", useFallback, { once: true });
      if (image.complete && image.naturalWidth === 0) useFallback();
    });
  const root = document.documentElement;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const motion = () => reducedMotion.matches ? "instant" : "smooth";
  const themeToggle = document.getElementById("themeToggle");
  function reflectTheme() {
    const dark = root.dataset.theme === "dark";
    themeToggle.setAttribute("aria-pressed", String(dark));
    themeToggle.setAttribute(
      "aria-label",
      dark ? "切换到浅色主题" : "切换到深色主题",
    );
  }
  themeToggle.addEventListener("click", () => {
    root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
    try {
      localStorage.setItem("weekly-theme", root.dataset.theme);
    } catch {
      /* Session-only preference. */
    }
    reflectTheme();
  });
  reflectTheme();

  const search = document.getElementById("searchInput");
  const recent = document.getElementById("recentFilter");
  const clear = document.getElementById("clearFilters");
  const rows = [...document.querySelectorAll(".feed-row")];
  const sections = [...document.querySelectorAll(".category")];
  const nav = [...document.querySelectorAll(".nav-item")];
  const categorySelect = document.getElementById("categorySelect");
  const directory = document.getElementById("directory");
  categorySelect.replaceChildren(
    ...nav.map((item) => new Option(item.textContent, item.dataset.category)),
  );
  let category = "all";
  let recentOnly = false;
  let previewTimer;
  let previewCover;
  let previewIndex;

  function refreshRecency() {
    const now = Date.now();
    for (const row of rows) {
      const age = now - Date.parse(row.dataset.published);
      const isRecent = age >= 0 && age <= 7 * 86400000;
      row.dataset.recent = String(isRecent);
      const mark = row.querySelector(".recent-mark");
      if (mark) mark.hidden = !isRecent;
    }
    document.getElementById("recentTotal").textContent = rows.filter(
      (row) => row.dataset.recent === "true",
    ).length;
  }

  function applyFilters() {
    stopPreview();
    const query = search.value.trim().toLocaleLowerCase();
    // Show how many matches each category would have with the current filters.
    const counts = new Map(nav.map((item) => [item.dataset.category, 0]));
    let count = 0;
    for (const row of rows) {
      const id = row.dataset.category;
      const matches =
        (!recentOnly || row.dataset.recent === "true") &&
        row.dataset.search.includes(query);
      if (matches) {
        counts.set(id, counts.get(id) + 1);
        counts.set("all", counts.get("all") + 1);
      }
      row.hidden = !matches || (category !== "all" && id !== category);
      if (!row.hidden) count++;
    }
    for (const section of sections) {
      const visible = counts.get(section.id);
      section.hidden =
        !visible || (category !== "all" && section.id !== category);
      section.querySelector(".category-count").textContent =
        `${visible} 份周刊`;
    }
    for (const [index, item] of nav.entries()) {
      const matches = counts.get(item.dataset.category);
      item.dataset.count = matches;
      categorySelect.options[index].text = `${item.textContent} (${matches})`;
      const selected = item.dataset.category === category;
      item.dataset.active = String(selected);
      if (selected) item.setAttribute("aria-current", "true");
      else item.removeAttribute("aria-current");
    }
    recent.setAttribute("aria-pressed", String(recentOnly));
    categorySelect.value = category;
    clear.hidden = !query && !recentOnly && category === "all";
    document.getElementById("noResults").hidden = count !== 0;
    const label = nav.find(
      (item) => item.dataset.category === category,
    )?.textContent;
    document.getElementById("resultCount").textContent =
      category === "all"
        ? `显示 ${count} / ${rows.length} 份周刊`
        : `${label} · ${count} 份周刊`;
  }

  function chooseCategory(id) {
    category = id;
    applyFilters();
    if (directory.getBoundingClientRect().top < 0) {
      directory.scrollIntoView({ block: "start" });
    }
  }
  nav.forEach((item) =>
    item.addEventListener("click", (event) => {
      event.preventDefault();
      chooseCategory(item.dataset.category);
    }),
  );
  categorySelect.addEventListener("change", () => {
    chooseCategory(categorySelect.value);
  });
  search.addEventListener("input", applyFilters);
  recent.addEventListener("click", () => {
    recentOnly = !recentOnly;
    refreshRecency();
    applyFilters();
  });
  function reset() {
    category = "all";
    recentOnly = false;
    search.value = "";
    applyFilters();
    search.focus({ preventScroll: true });
  }
  clear.addEventListener("click", reset);
  document.getElementById("resetFilters").addEventListener("click", reset);
  document.addEventListener("keydown", (event) => {
    if (reader.open) return;
    if (
      event.key === "/" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.target.closest("input, textarea, select, [contenteditable]")
    ) {
      event.preventDefault();
      search.focus({ preventScroll: true });
      directory.scrollIntoView({ block: "start" });
    }
    if (event.key === "Escape" && document.activeElement === search) {
      search.value = "";
      applyFilters();
    }
  });
  refreshRecency();
  applyFilters();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      refreshRecency();
      applyFilters();
    }
  });

  const back = document.getElementById("backToTop");
  function reflectScroll() {
    back.hidden = window.scrollY < 400;
  }
  window.addEventListener("scroll", reflectScroll, { passive: true });
  back.addEventListener("click", () =>
    window.scrollTo({ top: 0, behavior: motion() }),
  );
  reflectScroll();

  // The same static links also form a readable archive without JavaScript.
  const reader = document.getElementById("reader");
  const pageText = document.getElementById("pageText");
  const contents = document.getElementById("contents");
  const prevPage = document.getElementById("prevPage");
  const nextPage = document.getElementById("nextPage");
  const spread = reader.querySelector(".spread");
  const leaf = spread.querySelector(".leaf");
  const inside = spread.querySelector(".inside");
  let pages = [];
  let page = 0;

  function clearTurn() {
    spread.querySelectorAll(".sheet").forEach((sheet) => sheet.remove());
  }
  reader.addEventListener("close", clearTurn);

  function copyFace(source) {
    const copy = source.cloneNode(true);
    copy.inert = true;
    copy.setAttribute("aria-hidden", "true");
    copy.classList.add("sheet");
    copy.querySelector("#closeBook")?.remove();
    copy.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
    spread.append(copy);
    copy.scrollTop = source.scrollTop;
    const preview = copy.querySelector(".pageText > div");
    if (preview) preview.scrollTop = pageText.firstElementChild.scrollTop;
    return copy;
  }

  // The right page lifts first, then the left face settles on the other side
  // of the spine. Single-page screens only show the right half of that arc.
  function flipSheet(oldPage, oldIndex, backwards) {
    const single = !oldIndex;
    const duration = single ? 530 : 760;
    const timing = {
      duration,
      direction: backwards ? "reverse" : "normal",
      easing: "cubic-bezier(.42, 0, .58, 1)",
      fill: "both",
    };
    const front = backwards ? copyFace(leaf) : oldPage;
    const back = single || backwards ? oldIndex : copyFace(inside);
    const sheets = [...spread.querySelectorAll(".sheet")];
    spread.style.setProperty("--turn-time", duration + "ms");
    function rotate(face, degrees, tilt, light, offset) {
      return {
        offset,
        transform: `perspective(2300px) rotateY(${degrees}deg) skewY(${tilt}deg)`,
        filter: `brightness(${light})`,
        boxShadow: `${face * 16 * (1 - light)}px 4px 24px rgb(0 0 0 / ${1 - light})`,
      };
    }
    front.classList.add("moving");
    const edge = single ? 1 : 0.5;
    const animation = front.animate(
      [
        rotate(1, 0, 0, 1, 0),
        rotate(1, -52, -3, 0.95, edge * 0.6),
        rotate(1, -91, -1, 0.72, edge),
        rotate(1, -91, -1, 0.72, 1),
      ],
      timing,
    );
    if (back) {
      back.classList.add("moving");
      back.animate(
        [
          rotate(-1, 91, 1, 0.7, 0),
          rotate(-1, 91, 1, 0.7, 0.5),
          rotate(-1, 48, 2, 0.9, 0.72),
          rotate(-1, 0, 0, 1, 1),
        ],
        timing,
      );
    }
    animation.onfinish = () => sheets.forEach((sheet) => sheet.remove());
  }

  function turnTo(index) {
    if (index < 0 || index >= pages.length) return;
    if (reader.open && index === page) return;
    clearTurn();
    const animate = reader.open && motion() !== "instant";
    const oldPage = animate ? copyFace(leaf) : null;
    const oldIndex =
      animate && matchMedia("(min-width: 661px)").matches
        ? copyFace(inside)
        : null;
    const focus = document.activeElement;
    const backwards = index < page;
    page = index;
    const entry = pages[page];
    const original = entry.querySelector("a");
    const title = document.createElement("h3");
    title.textContent = original.textContent;
    const read = original.cloneNode(false);
    read.textContent = "阅读原文 ↗";
    const date = entry.querySelector("time");
    const excerpt = entry.querySelector("p");
    const preview = document.createElement("div");
    if (date) preview.append(date.cloneNode(true));
    preview.append(title);
    if (excerpt) preview.append(excerpt.cloneNode(true));
    pageText.replaceChildren(preview, read);
    document.getElementById("folio").textContent =
      `${page + 1} / ${pages.length}`;
    prevPage.disabled = page === 0;
    nextPage.disabled = page === pages.length - 1;
    if (focus === nextPage && nextPage.disabled) prevPage.focus();
    if (focus === prevPage && prevPage.disabled) nextPage.focus();
    if (focus?.classList.contains("article-link"))
      read.focus({ preventScroll: true });
    for (const [i, button] of [...contents.children].entries()) {
      if (i === page) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    if (oldPage) flipSheet(oldPage, oldIndex, backwards);
  }

  function matchingPage(entries) {
    const query = search.value.trim().toLocaleLowerCase();
    return Math.max(0, entries.findIndex((entry) =>
      entry.querySelector("a").textContent.toLocaleLowerCase().includes(query),
    ));
  }

  // Keep a single preview on the shelf. The reader and its links stay untouched.
  function stopPreview() {
    clearTimeout(previewTimer);
    previewCover?.querySelectorAll(".preview-page, .preview-cover")
      .forEach((face) => face.remove());
    previewCover = null;
    previewIndex = undefined;
  }

  function previewBook(cover) {
    const entries = [...cover.closest(".feed-row").querySelectorAll(".book-pages li")];
    if (!entries.length || reader.open || document.hidden || reducedMotion.matches) return;
    let index = matchingPage(entries);
    function showPage() {
      const entry = entries[index];
      const paper = document.createElement("span");
      paper.className = "preview-page";
      paper.setAttribute("aria-hidden", "true");
      const line = (tag, text) => {
        const part = document.createElement(tag);
        part.textContent = text;
        paper.append(part);
      };
      line("b", cover.querySelector(".book-name").textContent);
      const date = entry.querySelector("time");
      if (date) paper.append(date.cloneNode(true));
      line("strong", entry.querySelector("a").textContent);
      const excerpt = entry.querySelector("p");
      if (excerpt) line("span", excerpt.textContent);
      line("small", `${index + 1} / ${entries.length}　翻阅 →`);

      let front = cover.querySelector(".preview-page");
      if (!front) {
        front = document.createElement("span");
        front.className = "preview-cover";
        front.setAttribute("aria-hidden", "true");
        for (const part of cover.children) front.append(part.cloneNode(true));
        cover.append(front);
      }
      front.before(paper);
      const turn = front.animate([
        { transform: "perspective(900px) rotateY(0deg)" },
        { transform: "perspective(900px) rotateY(-62deg) skewY(-3deg)", offset: 0.74 },
        { transform: "perspective(900px) rotateY(-90deg)" },
      ], { duration: 580, easing: "ease-in-out", fill: "forwards" });
      turn.onfinish = () => front.remove();
      previewIndex = index;
      index = (index + 1) % entries.length;
      if (entries.length > 1) previewTimer = setTimeout(showPage, 4000);
    }
    showPage();
  }

  document.addEventListener("visibilitychange", stopPreview);
  reducedMotion.addEventListener("change", stopPreview);
  window.addEventListener("blur", stopPreview);

  function openBook(row) {
    const cover = row.querySelector(".book-cover");
    const selected = previewCover === cover ? previewIndex : undefined;
    stopPreview();
    pages = [...row.querySelectorAll(".book-pages li")];
    const home = row.querySelector("a.home-link");
    document.getElementById("bookTopic").textContent =
      cover.querySelector(".book-topic").textContent;
    document.getElementById("bookTitle").textContent =
      row.querySelector("h3").textContent;
    document.getElementById("bookDescription").textContent =
      row.querySelector(".feed-description").textContent;
    const bookHome = document.getElementById("bookHome");
    bookHome.hidden = !home;
    if (home) bookHome.href = home.href;
    reader.style.setProperty(
      "--cloth",
      getComputedStyle(cover).getPropertyValue("--cloth"),
    );
    contents.replaceChildren(
      ...pages.map((entry, i) => {
        const button = document.createElement("button");
        button.textContent = entry.querySelector("a").textContent;
        button.title = button.textContent;
        button.addEventListener("click", () => turnTo(i));
        return button;
      }),
    );
    reader.querySelector(".turns").hidden = !pages.length;
    if (pages.length) turnTo(selected ?? matchingPage(pages));
    else
      pageText.replaceChildren(
        row.querySelector(".feed-description").cloneNode(true),
        row.querySelector(".missing").cloneNode(true),
      );
    reader.showModal();
    reader.scrollTop = 0;
    inside.scrollTop = 0;
  }
  for (const row of rows) {
    const cover = row.querySelector(".book-cover");
    cover.addEventListener("pointerenter", (event) => {
      if (event.pointerType !== "mouse" || event.buttons || reducedMotion.matches) return;
      stopPreview();
      previewCover = cover;
      previewTimer = setTimeout(() => previewBook(cover), 500);
    });
    cover.addEventListener("pointerleave", stopPreview);
    cover.addEventListener("click", () => openBook(row));
  }
  document
    .getElementById("closeBook")
    .addEventListener("click", () => reader.close());
  prevPage.addEventListener("click", () => turnTo(page - 1));
  nextPage.addEventListener("click", () => turnTo(page + 1));
  reader.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      turnTo(page + (event.key === "ArrowLeft" ? -1 : 1));
    }
  });
  reader.addEventListener("click", (event) => {
    if (event.target === reader) reader.close();
  });
  let touchStart;
  reader.addEventListener(
    "touchstart",
    (event) => {
      touchStart = event.touches.length === 1 ? event.touches[0] : null;
    },
    { passive: true },
  );
  reader.addEventListener("touchend", (event) => {
    if (!touchStart) return;
    const end = event.changedTouches[0];
    const dx = end.clientX - touchStart.clientX;
    if (
      Math.abs(dx) > 48 &&
      Math.abs(dx) > 2 * Math.abs(end.clientY - touchStart.clientY)
    ) {
      turnTo(page + (dx < 0 ? 1 : -1));
    }
    touchStart = null;
  });

  const track = document.getElementById("featuredTrack");
  if (track) {
    const cards = [...track.children];
    const previous = document.getElementById("previousArticle");
    const next = document.getElementById("nextArticle");
    const dots = document.getElementById("articleDots");
    const covers = document.getElementById("coverView");
    const list = document.getElementById("listView");
    const positionLabel = document.getElementById("articlePosition");
    let listing = false;
    let active = 0;
    let positions = [];
    let settling = 0;

    function setView(showList) {
      if (listing === showList) return;
      stopSettling();
      listing = showList;
      track.classList.toggle("is-list", listing);
      track.tabIndex = listing ? -1 : 0;
      covers.setAttribute("aria-pressed", String(!listing));
      list.setAttribute("aria-pressed", String(listing));
      if (!listing) {
        // Keep the reader's place, even after resizing in list view.
        const index = active;
        measure();
        track.scrollLeft = positions[Math.min(index, positions.length - 1)];
        reflectCarousel();
      }
    }
    covers.addEventListener("click", () => setView(false));
    list.addEventListener("click", () => setView(true));

    function measure() {
      if (listing) return;
      // Centered layouts can round the last snap point and scrollWidth differently.
      const start = cards[0].getBoundingClientRect().left;
      const maximum = track.scrollWidth - track.clientWidth;
      positions = [
        ...new Set(
          cards.map((card) => {
            const left = card.getBoundingClientRect().left - start;
            return left >= maximum - 1 ? maximum : left;
          }),
        ),
      ];
      dots.replaceChildren(
        ...positions.map((_, index) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "carousel-dot";
          button.dataset.test = "carousel-dot";
          button.setAttribute("aria-label", `查看第 ${index + 1} 篇起的文章`);
          button.addEventListener("click", () => goTo(index));
          return button;
        }),
      );
      reflectCarousel(true);
    }
    function reflectCarousel(force = false) {
      if (listing) return;
      const left = track.scrollLeft;
      const current = positions.reduce(
        (nearest, value, index) =>
          Math.abs(value - left) < Math.abs(positions[nearest] - left)
            ? index
            : nearest,
        0,
      );
      if (!force && current === active) return;
      active = current;
      cards.forEach((card, index) => {
        card.dataset.active = String(index === active);
      });
      [...dots.children].forEach((dot, index) => {
        if (index === active) dot.setAttribute("aria-current", "true");
        else dot.removeAttribute("aria-current");
      });
      previous.disabled = active === 0;
      next.disabled = active === positions.length - 1;
      const shown = cards.length - positions.length + 1;
      positionLabel.textContent =
        `${active + 1}${shown > 1 ? `–${Math.min(cards.length, active + shown)}` : ""} / ${cards.length}`;
    }
    function stopSettling() {
      cancelAnimationFrame(settling);
      track.classList.remove("is-settling");
    }
    function goTo(index) {
      stopSettling();
      const target = Math.max(0, Math.min(positions.length - 1, index));
      if (motion() === "instant") {
        track.scrollLeft = positions[target];
        return;
      }
      // Native snap can rewind a drag or stop a long jump early in WebKit.
      const from = track.scrollLeft;
      const start = performance.now();
      const duration = Math.abs(target - active) > 1 ? 360 : 240;
      track.classList.add("is-settling");
      function frame(now) {
        const t = Math.min(1, Math.max(0, (now - start) / duration));
        const to = positions[Math.min(target, positions.length - 1)];
        track.scrollLeft = to + (from - to) * (1 - t) ** 3;
        if (t < 1) settling = requestAnimationFrame(frame);
        else stopSettling();
      }
      settling = requestAnimationFrame(frame);
    }
    previous.addEventListener("click", () => goTo(active - 1));
    next.addEventListener("click", () => goTo(active + 1));
    track.addEventListener("keydown", (event) => {
      if (listing) return;
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        goTo(active + (event.key === "ArrowRight" ? 1 : -1));
      }
    });
    track.addEventListener("scroll", () => reflectCarousel(), { passive: true });
    new ResizeObserver(measure).observe(track);
    let drag = null;
    let suppressClick = false;
    track.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick = false;
      if (listing) return;
      drag = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        time: event.timeStamp,
        left: track.scrollLeft,
        index: active,
        moved: false,
      };
    });
    track.addEventListener("pointermove", (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      const delta = event.clientX - drag.x;
      if (!drag.moved) {
        const dy = event.clientY - drag.y;
        if (Math.max(Math.abs(delta), Math.abs(dy)) < 8) return;
        // Keep taps on links and leave vertical pans and pinch zoom to the browser.
        if (Math.abs(delta) <= Math.abs(dy)) {
          drag = null;
          return;
        }
        track.setPointerCapture(event.pointerId);
        drag.moved = true;
        track.classList.add("is-dragging");
        stopSettling();
      }
      const first = positions[Math.max(0, drag.index - 1)];
      const last = positions[Math.min(positions.length - 1, drag.index + 1)];
      track.scrollLeft = Math.max(first, Math.min(last, drag.left - delta));
    });
    function endDrag(event) {
      if (!drag || drag.id !== event.pointerId) return;
      const start = drag;
      drag = null;
      if (!start.moved) return;
      suppressClick = true;
      const dx = event.clientX - start.x;
      const distance = Math.abs(dx);
      const flick =
        distance > 28 && distance > (event.timeStamp - start.time) * 0.45;
      const advance =
        event.type === "pointerup" &&
        (distance > Math.min(60, track.clientWidth * 0.15) || flick);
      goTo(advance ? start.index - Math.sign(dx) : start.index);
      track.classList.remove("is-dragging");
    }
    track.addEventListener("pointerup", endDrag);
    track.addEventListener("pointercancel", endDrag);
    track.addEventListener("lostpointercapture", (event) => {
      if (event.target === track) endDrag(event);
    });
    track.addEventListener("pointerleave", (event) => {
      if (drag && !drag.moved) endDrag(event);
    });
    track.addEventListener(
      "click",
      (event) => {
        if (event.detail === 0 || listing) return;
        if (suppressClick) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        // Tapping the visible edge of a neighboring cover brings it into view.
        const card = event.target.closest(".featured-card");
        if (card && positions.length === cards.length && cards[active] !== card) {
          event.preventDefault();
          goTo(cards.indexOf(card));
        }
      },
      true,
    );
    track.addEventListener("dragstart", (event) => event.preventDefault());
    measure();
  }
})();
