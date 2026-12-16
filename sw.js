'use strict';

/*
  Офлайн-режим веб-версии «Замера дверей».

  Список файлов приложения собирается при сборке
  (_web_tools/build_web.ps1) в offline-manifest.json: туда попадает всё, без
  чего приложение не запустится без сети — оболочка, main.dart.js, шрифты,
  картинки и CanvasKit. В том же файле лежит версия сборки.

  Версия кэша берётся из offline-manifest.json, поэтому две разные сборки
  никогда не смешиваются, даже если метка ниже осталась неподставленной
  (например, при ручном `flutter build web` без скрипта).

  Метка 20261217024103 нужна для другого: она меняется от сборки к сборке,
  и браузер видит новый файл воркера, скачивает новые файлы и удаляет старый
  кэш. Обновление приходит при следующем запуске приложения.
*/

const BUILD_STAMP = '20261217024103';
const MANIFEST_URL = 'offline-manifest.json';
const CACHE_PREFIX = 'zamer-web-';

/** Имя кэша этой сборки: подставляется после чтения манифеста. */
let cacheName = null;
let manifestPromise = null;

function scoped(path) {
  return new URL(path, self.registration.scope).toString();
}

/** Читает offline-manifest.json один раз за жизнь воркера. */
function loadManifest() {
  manifestPromise ??= (async () => {
    const response = await fetch(scoped(MANIFEST_URL), { cache: 'reload' });
    if (!response.ok) {
      throw new Error('Не удалось прочитать ' + MANIFEST_URL);
    }
    const data = await response.json();
    const version = String(data.version || 'dev');
    cacheName = CACHE_PREFIX + version;
    return {
      version,
      files: Array.isArray(data.files) ? data.files : [],
    };
  })();
  return manifestPromise;
}

async function openCache() {
  if (cacheName === null) {
    await loadManifest();
  }
  return caches.open(cacheName);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const manifest = await loadManifest();
      const cache = await caches.open(cacheName);
      // Кладём файлы по одному: сбой одного не отменяет установку остальных.
      await Promise.all(
        manifest.files.map(async (file) => {
          try {
            await cache.add(new Request(scoped(file), { cache: 'reload' }));
          } catch (error) {
            console.warn('[sw] файл не попал в кэш:', file, error);
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await loadManifest();
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== cacheName)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }
  event.respondWith(handleAsset(request));
});

/** Страница: сначала сеть (чтобы обновления приходили), офлайн — из кэша. */
async function handleNavigation(request) {
  const cache = await openCache();
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(scoped('index.html'), response.clone());
    }
    return response;
  } catch (error) {
    const cached =
      (await cache.match(scoped('index.html'), { ignoreSearch: true })) ||
      (await cache.match(scoped('.'), { ignoreSearch: true }));
    if (cached) {
      return cached;
    }
    return new Response(
      'Приложение ещё не сохранено на устройстве. Откройте сайт при ' +
        'подключении к сети — дальше он работает без интернета.',
      {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      },
    );
  }
}

/** Файлы приложения: сначала кэш, затем сеть (и сразу в кэш). */
async function handleAsset(request) {
  const cache = await openCache();
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) {
    return cached;
  }
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      await cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    return cached || new Response('', { status: 504, statusText: 'Нет сети' });
  }
}

// Метка сборки: см. комментарий в начале файла.
self.__ZAMER_BUILD = BUILD_STAMP;
