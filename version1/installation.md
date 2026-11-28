## Version 1 Installation

Version 1 only reads what YOURLS already logs for each click (time, IP, user agent, referrer, country). It adds no client-side tracking or device fingerprinting, so choose it if that matters to you. It uses [WhichBrowser](https://github.com/WhichBrowser/Parser-PHP) to read the user agent and [ipinfo.io](https://ipinfo.io) for the city and time zone of each IP.

It adds a **Visitors** tab to each link's stats page with three views:

| Timeline | Table | Summary |
|---|---|---|
| ![Timeline view](screenshots/timeline.png) | ![Table view](screenshots/table.png) | ![Summary view](screenshots/summary.png) |

- **Timeline**: clicks grouped by day, each showing the device, browser and OS; the location, visitor's local time and IP; and the referrer. The full user agent sits behind "Details".
- **Table**: a compact six-column table; click a row for its full details.
- **Summary**: human vs bot visits, unique IPs, and breakdowns by device type, browser, OS, location, referrer and device.
- A toolbar switches views, hides bots (on by default) and filters by any text (city, browser, IP, referrer…). Your choice of view is remembered in the browser.

### Steps

1. Install WhichBrowser with Composer, from your YOURLS folder: `composer require whichbrowser/parser`.
   - The plugin finds it automatically in `includes/vendor/`, `vendor/` (YOURLS root) or the plugin's own `vendor/` folder.
   - If it lives somewhere else, add `define('DEVICE_DETAILS_AUTOLOAD', '/path/to/vendor/autoload.php');` to `config.php`.
   - If WhichBrowser can't be found, the plugin shows a notice in the admin area and does nothing else.
2. In `/user/plugins`, create a new directory named `device-details`.
3. Copy the version 1 `plugin.php` **and the `assets` folder** into it, so you have:
   ```
   user/plugins/device-details/plugin.php
   user/plugins/device-details/assets/device-details.css
   user/plugins/device-details/assets/device-details.js
   ```
4. Go to the Plugins admin page (eg. `http://sho.rt/admin/plugins.php`) and activate it.
5. Even if the admin area is private, you can make the link stats page public.
   - Do this by adding `define('YOURLS_PRIVATE_INFOS', false);` to `config.php`.
   - The Visitors tab shows visitors' IPs and locations, so think about whether you want that public.

### Optional settings (`config.php`)

| Constant | What it does |
|---|---|
| `DEVICE_DETAILS_IPINFO_TOKEN` | Your ipinfo.io API token, for higher rate limits. Without it the free, unauthenticated tier is used. |
| `DEVICE_DETAILS_CACHE_PATH` | Folder for cached ipinfo.io lookups. Keep it outside your web root. |
| `DEVICE_DETAILS_AUTOLOAD` | Path to the Composer `autoload.php` that includes WhichBrowser. |

### Performance and privacy

- ipinfo.io lookups are cached per IP for 30 days (1 hour after a failed lookup), with a 2 second timeout. Each stats page load makes at most 25 new lookups; the rest fill in from the cache on later loads.
- By default the cache is a `YOURLS_CACHE/device-details` folder next to (outside of) your YOURLS install, or your system's temp folder if that isn't writable. The `device_details_cache_dir` filter can change it.
- Everything shown is escaped. Visitor-controlled values such as user agents and referrers are never rendered as HTML, and referrers are only linked when they're `http(s)` URLs.
- Please make sure you're following your local privacy laws when using this plugin.

### Note

This version is unfortunately not compatible with [Download Plugins](https://github.com/krissss/yourls-download-plugin).
