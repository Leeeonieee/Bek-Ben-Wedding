
const API_URL = "https://bek-ben-wedding.onrender.com";
const TOKEN_KEY = "bek-ben-gallery-token";

const loginSection = document.getElementById("login-section");
const gallerySection = document.getElementById("gallery-section");

const loginForm = document.getElementById("login-form");
const usernameInput = document.getElementById("username");
const passwordInput = document.getElementById("password");
const loginButton = document.getElementById("login-button");
const loginMessage = document.getElementById("login-message");

const logoutButton = document.getElementById("logout-button");
const refreshButton = document.getElementById("refresh-button");
const guestSearch = document.getElementById("guest-search");

const gallerySummary = document.getElementById("gallery-summary");
const galleryMessage = document.getElementById("gallery-message");
const guestGallery = document.getElementById("guest-gallery");
const emptyGallery = document.getElementById("empty-gallery");

const lightbox = document.getElementById("lightbox");
const lightboxMedia = document.getElementById("lightbox-media");
const lightboxCaption = document.getElementById("lightbox-caption");
const closeLightboxButton = document.getElementById("close-lightbox");
const previousMediaButton = document.getElementById("previous-media");
const nextMediaButton = document.getElementById("next-media");
const downloadButton = document.getElementById("download-button");

let galleryData = [];
let currentMediaList = [];
let currentMediaIndex = 0;
let touchStartX = 0;
let touchStartY = 0;

function getToken() {
  return sessionStorage.getItem(TOKEN_KEY);
}

function getAuthHeaders() {
  return {
    Authorization: `Bearer ${getToken()}`
  };
}

function showLogin() {
  loginSection.hidden = false;
  gallerySection.hidden = true;
}

function showGallery() {
  loginSection.hidden = true;
  gallerySection.hidden = false;
}

function logout() {
  sessionStorage.removeItem(TOKEN_KEY);

  galleryData = [];
  guestGallery.replaceChildren();

  closeLightbox();

  loginForm.reset();
  loginMessage.textContent = "";
  galleryMessage.textContent = "";
  gallerySummary.textContent = "";

  showLogin();
}

function formatFileSize(bytes) {
  if (bytes === null || bytes === undefined || bytes === 0) {
    return "Size unavailable";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = bytes;
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }

  return `${size.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function getMediaUrl(file) {
  return new URL(file.mediaUrl, API_URL).href;
}

function getDownloadUrl(file) {
  const url = new URL(file.mediaUrl, API_URL);
  url.searchParams.set("download", "1");
  return url.href;
}

// Sign in.
loginForm.addEventListener("submit", async event => {
  event.preventDefault();

  loginMessage.textContent = "";
  loginButton.disabled = true;
  loginButton.textContent = "Signing in...";

  try {
    const response = await fetch(`${API_URL}/gallery/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        username: usernameInput.value.trim(),
        password: passwordInput.value
      })
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Sign-in failed.");
    }

    sessionStorage.setItem(TOKEN_KEY, result.token);
    passwordInput.value = "";

    await loadGallery();
  } catch (error) {
    loginMessage.textContent = error.message;
    showLogin();
  } finally {
    loginButton.disabled = false;
    loginButton.textContent = "Enter Gallery";
  }
});

// Load the private gallery.
async function loadGallery() {
  const token = getToken();

  if (!token) {
    showLogin();
    return;
  }

  galleryMessage.textContent = "Loading your wedding memories...";
  gallerySummary.textContent = "Connecting to Google Drive...";
  guestGallery.replaceChildren();
  emptyGallery.hidden = true;

  refreshButton.disabled = true;
  refreshButton.textContent = "Loading...";

  try {
    const response = await fetch(`${API_URL}/gallery/files`, {
      method: "GET",
      headers: getAuthHeaders(),
      cache: "no-store"
    });

    const result = await response.json();

    if (response.status === 401) {
      sessionStorage.removeItem(TOKEN_KEY);
      throw new Error("Your login has expired. Please sign in again.");
    }

    if (!response.ok) {
      throw new Error(result.error || "Could not load the gallery.");
    }

    galleryData = result.guests || [];

    showGallery();

    gallerySummary.textContent =
      `${result.guestCount} guests · ${result.fileCount} photos and videos`;

    galleryMessage.textContent = "";

    renderGallery();
  } catch (error) {
    galleryMessage.textContent = error.message;

    if (!getToken()) {
      showLogin();
      loginMessage.textContent = error.message;
    } else {
      showGallery();
    }
  } finally {
    refreshButton.disabled = false;
    refreshButton.textContent = "Refresh Gallery";
  }
}

// Create a gallery media card.
function createMediaCard(file, guestName, guestFiles) {
  const card = document.createElement("article");
  card.className = "media-card";

  const previewButton = document.createElement("button");
  previewButton.type = "button";
  previewButton.className = "media-preview";
  previewButton.setAttribute("aria-label", `View ${file.name}`);

  const mediaUrl = getMediaUrl(file);
  const isVideo = file.mimeType.startsWith("video/");

  if (isVideo) {
    const video = document.createElement("video");

    video.src = mediaUrl;
    video.preload = "none";
    video.muted = true;
    video.playsInline = true;

    previewButton.appendChild(video);

    const indicator = document.createElement("span");
    indicator.className = "video-indicator";
    indicator.textContent = "▶";
    indicator.setAttribute("aria-hidden", "true");

    previewButton.appendChild(indicator);
  } else {
    const image = document.createElement("img");

    image.src = mediaUrl;
    image.alt = file.name;
    image.loading = "lazy";
    image.decoding = "async";

    previewButton.appendChild(image);
  }

  previewButton.addEventListener("click", () => {
    openLightbox(file, guestFiles);
  });

  const info = document.createElement("div");
  info.className = "media-info";

  const name = document.createElement("span");
  name.className = "media-name";
  name.textContent = file.name;
  name.title = file.name;

  const size = document.createElement("span");
  size.className = "media-size";
  size.textContent = formatFileSize(file.size);

  info.append(name, size);
  card.append(previewButton, info);

  return card;
}

// Render guest folders.
function renderGallery() {
  guestGallery.replaceChildren();

  const searchTerm = guestSearch.value.trim().toLowerCase();

  const filteredGuests = galleryData.filter(guest =>
    guest.guestName.toLowerCase().includes(searchTerm)
  );

  emptyGallery.hidden = filteredGuests.length > 0;

  if (filteredGuests.length === 0) {
    emptyGallery.querySelector("p").textContent = searchTerm
      ? "No guests match your search."
      : "There are no uploaded photos or videos to display here yet.";

    return;
  }

  filteredGuests.forEach(guest => {
    const section = document.createElement("section");
    section.className = "guest-section";

    const heading = document.createElement("div");
    heading.className = "guest-heading";

    const guestName = document.createElement("h3");
    guestName.textContent = guest.guestName;

    const count = document.createElement("span");
    count.className = "guest-count";

    const fileCount = guest.files.length;
    count.textContent = `${fileCount} ${fileCount === 1 ? "FILE" : "FILES"}`;

    heading.append(guestName, count);
    section.appendChild(heading);

    if (fileCount === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-guest";
      empty.textContent = "No photos or videos uploaded yet.";

      section.appendChild(empty);
    } else {
      const grid = document.createElement("div");
      grid.className = "media-grid";

      guest.files.forEach(file => {
        grid.appendChild(
          createMediaCard(file, guest.guestName, guest.files)
        );
      });

      section.appendChild(grid);
    }

    guestGallery.appendChild(section);
  });
}

// Open the full-screen viewer.
function openLightbox(file, guestFiles) {
  currentMediaList = guestFiles;
  currentMediaIndex = guestFiles.findIndex(item => item.id === file.id);

  if (currentMediaIndex < 0) return;

  displayLightboxMedia();

  lightbox.hidden = false;
  document.body.classList.add("modal-open");
}

// Display the current photo or video.
function displayLightboxMedia() {
  const file = currentMediaList[currentMediaIndex];

  if (!file) return;

  const oldVideo = lightboxMedia.querySelector("video");

  if (oldVideo) {
    oldVideo.pause();
    oldVideo.removeAttribute("src");
    oldVideo.load();
  }

  lightboxMedia.replaceChildren();

  const mediaUrl = getMediaUrl(file);
  const isVideo = file.mimeType.startsWith("video/");

  let mediaElement;

  if (isVideo) {
    mediaElement = document.createElement("video");
    mediaElement.controls = true;
    mediaElement.autoplay = true;
    mediaElement.playsInline = true;
    mediaElement.preload = "metadata";
  } else {
    mediaElement = document.createElement("img");
    mediaElement.alt = file.name;
  }

  mediaElement.src = mediaUrl;

  lightboxMedia.appendChild(mediaElement);

  lightboxCaption.textContent = file.name;

  // The backend streams the original file as an attachment.
  downloadButton.href = getDownloadUrl(file);
  downloadButton.removeAttribute("target");
  downloadButton.setAttribute("download", file.name);
  downloadButton.rel = "noopener";
  downloadButton.textContent = "Download Original";

  previousMediaButton.disabled = currentMediaIndex <= 0;
  nextMediaButton.disabled =
    currentMediaIndex >= currentMediaList.length - 1;

  previousMediaButton.style.opacity =
    previousMediaButton.disabled ? "0.3" : "1";

  nextMediaButton.style.opacity =
    nextMediaButton.disabled ? "0.3" : "1";
}

function closeLightbox() {
  const video = lightboxMedia.querySelector("video");

  if (video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }

  lightboxMedia.replaceChildren();
  lightbox.hidden = true;
  document.body.classList.remove("modal-open");

  currentMediaList = [];
  currentMediaIndex = 0;
}

function showPreviousMedia() {
  if (currentMediaIndex > 0) {
    currentMediaIndex--;
    displayLightboxMedia();
  }
}

function showNextMedia() {
  if (currentMediaIndex < currentMediaList.length - 1) {
    currentMediaIndex++;
    displayLightboxMedia();
  }
}

// Touchscreen swipe navigation.
lightbox.addEventListener("touchstart", event => {
  if (event.touches.length !== 1) return;

  touchStartX = event.touches[0].clientX;
  touchStartY = event.touches[0].clientY;
}, { passive: true });

lightbox.addEventListener("touchend", event => {
  if (!touchStartX && !touchStartY) return;

  const touchEndX = event.changedTouches[0].clientX;
  const touchEndY = event.changedTouches[0].clientY;

  const differenceX = touchEndX - touchStartX;
  const differenceY = touchEndY - touchStartY;

  if (
    Math.abs(differenceX) > 65 &&
    Math.abs(differenceX) > Math.abs(differenceY) * 1.3
  ) {
    if (differenceX > 0) {
      showPreviousMedia();
    } else {
      showNextMedia();
    }
  }

  touchStartX = 0;
  touchStartY = 0;
}, { passive: true });

// Event listeners.
logoutButton.addEventListener("click", logout);
refreshButton.addEventListener("click", loadGallery);
guestSearch.addEventListener("input", renderGallery);
closeLightboxButton.addEventListener("click", closeLightbox);
previousMediaButton.addEventListener("click", showPreviousMedia);
nextMediaButton.addEventListener("click", showNextMedia);

lightbox.addEventListener("click", event => {
  if (event.target === lightbox) {
    closeLightbox();
  }
});

document.addEventListener("keydown", event => {
  if (lightbox.hidden) return;

  if (event.key === "Escape") closeLightbox();
  if (event.key === "ArrowLeft") showPreviousMedia();
  if (event.key === "ArrowRight") showNextMedia();
});

// Restore the login for this browser tab if the token is valid.
if (getToken()) {
  loadGallery();
} else {
  showLogin();
}
