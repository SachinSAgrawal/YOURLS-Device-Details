<?php
/*
Plugin Name: Device Details
Plugin URI: https://github.com/SachinSAgrawal/YOURLS-Device-Details
Description: Adds a Visitors tab to stats pages with the device, browser, location and referrer of each click (Timeline, Table and Summary views). Uses WhichBrowser and ipinfo.io.
Version: 1.4
Author: Sachin Agrawal
Author URI: https://sachinagrawal.me
*/

// No direct call
if (!defined('YOURLS_ABSPATH')) {
    die();
}

/**
 * Load the user-agent parsing library WhichBrowser (composer require whichbrowser/parser).
 * The first autoloader found is used; define DEVICE_DETAILS_AUTOLOAD in config.php to point elsewhere.
 */
function device_details_load_whichbrowser(): bool
{
    if (class_exists('WhichBrowser\\Parser')) {
        return true;
    }

    $candidates = [
        YOURLS_INC . '/vendor/autoload.php',   // composer require inside YOURLS' own vendor dir
        YOURLS_ABSPATH . '/vendor/autoload.php', // composer require in the YOURLS root
        __DIR__ . '/vendor/autoload.php',       // composer require in this plugin's folder
    ];
    if (defined('DEVICE_DETAILS_AUTOLOAD')) {
        array_unshift($candidates, (string)DEVICE_DETAILS_AUTOLOAD);
    }

    foreach ($candidates as $autoload) {
        if (is_readable($autoload)) {
            require_once $autoload;
            if (class_exists('WhichBrowser\\Parser')) {
                return true;
            }
        }
    }

    return false;
}

if (!device_details_load_whichbrowser()) {
    // Don't break YOURLS: explain what's missing on admin pages and do nothing else.
    yourls_add_notice('<b>Device Details</b> needs WhichBrowser: run <code>composer require whichbrowser/parser</code> '
        . 'in your YOURLS folder (see version1/installation.md).');
    return;
}

/** Most recent clicks listed on the stats page. */
const DEVICE_DETAILS_ROW_LIMIT = 1000;
/** ipinfo.io lookups made per page load; the rest are filled in from cache on later loads. */
const DEVICE_DETAILS_LOOKUPS_PER_PAGE = 25;
/** How long a successful ipinfo.io lookup is cached. */
const DEVICE_DETAILS_CACHE_TTL = 30 * 86400;
/** How long a failed lookup is cached, so a slow or rate-limited API isn't retried on every load. */
const DEVICE_DETAILS_CACHE_FAIL_TTL = 3600;
/** Request timeout (seconds) for ipinfo.io. */
const DEVICE_DETAILS_HTTP_TIMEOUT = 2;
const DEVICE_DETAILS_IPINFO_URL = 'https://ipinfo.io/%s/json';
const DEVICE_DETAILS_WHOIS_URL = 'https://who.is/whois-ip/ip-address/%s';
const DEVICE_DETAILS_CACHE_SUBDIR = 'device-details';
const DEVICE_DETAILS_SECONDS_PER_MINUTE = 60;

const DEVICE_DETAILS_TAB_ID = 'stat_tab_visitors';
const DEVICE_DETAILS_DIRECT = 'direct';
const DEVICE_DETAILS_BOT_TYPE = 'bot';
const DEVICE_DETAILS_JSON_FLAGS = JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES;

yourls_add_action('post_yourls_info_stats', 'device_details_stats_table');
yourls_add_action('html_head', 'device_details_head');

/**
 * Load the Visitors tab CSS/JS on stats pages. Receives [ $context ] (YOURLS passes action args as one array).
 */
function device_details_head($context): void
{
    $context = is_array($context) ? (string)reset($context) : (string)$context;
    if ($context !== 'infos') {
        return;
    }

    $url = yourls_plugin_url(__DIR__);
    $data = yourls_get_plugin_data(__DIR__ . '/plugin.php');
    foreach (['css' => 'device-details.css', 'js' => 'device-details.js'] as $type => $file) {
        // Version + file time, so browsers drop cached copies whenever an asset changes.
        $v = rawurlencode(($data['Version'] ?? '') . '.' . (int)@filemtime(__DIR__ . '/assets/' . $file));
        $src = yourls_esc_url("$url/assets/$file?v=$v");
        echo $type === 'css'
            ? "<link rel=\"stylesheet\" href=\"$src\" type=\"text/css\" />\n"
            : "<script src=\"$src\" type=\"text/javascript\"></script>\n";
    }
}

/**
 * Folder for cached ipinfo.io responses. It should be outside the web root, since it holds
 * visitor locations. In order:
 * - DEVICE_DETAILS_CACHE_PATH, if defined in config.php
 * - a YOURLS_CACHE/device-details folder next to (outside of) the YOURLS install, if it can be used
 * - the system temp folder
 * The result can be changed with the 'device_details_cache_dir' filter.
 */
function device_details_cache_dir(): string
{
    static $dir = null;
    if ($dir !== null) {
        return $dir;
    }

    if (defined('DEVICE_DETAILS_CACHE_PATH') && DEVICE_DETAILS_CACHE_PATH) {
        $dir = rtrim((string)DEVICE_DETAILS_CACHE_PATH, '/');
    } else {
        $outside = dirname(YOURLS_ABSPATH) . '/YOURLS_CACHE';
        $usable = is_dir($outside) ? is_writable($outside) : is_writable(dirname($outside));
        $root = $usable ? $outside : sys_get_temp_dir() . '/yourls-' . substr(md5(YOURLS_SITE), 0, 8);
        $dir = $root . '/' . DEVICE_DETAILS_CACHE_SUBDIR;
    }

    $dir = (string)yourls_apply_filter('device_details_cache_dir', $dir);

    return $dir;
}

/**
 * Cached ipinfo.io data for an IP, or null when it isn't cached (or has expired).
 */
function device_details_cache_get(string $ip): ?array
{
    $file = device_details_cache_dir() . '/' . md5($ip) . '.json';
    if (!is_file($file) || !is_readable($file)) {
        return null;
    }

    $cached = json_decode((string)file_get_contents($file), true);
    if (!is_array($cached) || !isset($cached['expires'], $cached['data']) || $cached['expires'] < time()) {
        return null;
    }

    return (array)$cached['data'];
}

function device_details_cache_set(string $ip, array $data, int $ttl): void
{
    $dir = device_details_cache_dir();
    if (!is_dir($dir) && !@mkdir($dir, 0755, true)) {
        return;
    }
    if (!is_writable($dir)) {
        return;
    }

    @file_put_contents(
        $dir . '/' . md5($ip) . '.json',
        json_encode(['expires' => time() + $ttl, 'data' => $data]),
        LOCK_EX
    );
}

/**
 * ipinfo.io data for an IP (city, timezone...). Served from cache when possible; a live lookup is
 * only made when $allow_lookup is true. Returns an empty array when nothing is known.
 *
 * An API token can be set with `define('DEVICE_DETAILS_IPINFO_TOKEN', '...')` in config.php.
 */
function device_details_ip_info(string $ip, bool $allow_lookup): array
{
    if ($ip === '' || filter_var($ip, FILTER_VALIDATE_IP) === false) {
        return [];
    }

    $cached = device_details_cache_get($ip);
    if ($cached !== null) {
        return $cached;
    }
    if (!$allow_lookup) {
        return [];
    }

    $headers = ['Accept' => 'application/json'];
    if (defined('DEVICE_DETAILS_IPINFO_TOKEN') && DEVICE_DETAILS_IPINFO_TOKEN) {
        $headers['Authorization'] = 'Bearer ' . DEVICE_DETAILS_IPINFO_TOKEN;
    }

    $response = yourls_http_get(
        sprintf(DEVICE_DETAILS_IPINFO_URL, rawurlencode($ip)),
        $headers,
        [],
        ['timeout' => DEVICE_DETAILS_HTTP_TIMEOUT, 'connect_timeout' => DEVICE_DETAILS_HTTP_TIMEOUT]
    );

    $data = null;
    if (is_object($response) && !empty($response->success)) {
        $data = json_decode((string)$response->body, true);
    }

    if (!is_array($data) || isset($data['error'])) {
        device_details_cache_set($ip, [], DEVICE_DETAILS_CACHE_FAIL_TTL);
        return [];
    }

    // Keep only what's displayed.
    $data = array_intersect_key($data, array_flip(['city', 'region', 'country', 'timezone']));
    device_details_cache_set($ip, $data, DEVICE_DETAILS_CACHE_TTL);

    return $data;
}

/**
 * Offset in minutes from UTC for a timezone identifier (0 when unknown).
 */
function device_details_timezone_offset(string $timezone): int
{
    try {
        $timezone_object = new DateTimeZone($timezone);
    } catch (Exception $e) {
        return 0;
    }

    return intdiv($timezone_object->getOffset(new DateTime('now', $timezone_object)), DEVICE_DETAILS_SECONDS_PER_MINUTE);
}

function device_details_gmt_offset(int $offset_minutes): string
{
    $hours = intdiv(abs($offset_minutes), DEVICE_DETAILS_SECONDS_PER_MINUTE);

    return 'GMT' . ($offset_minutes < 0 ? '-' : '+') . $hours;
}

/**
 * Visitors tab on the stats page: one record per click, rendered by assets/device-details.js
 * (Timeline, Table and Summary views). Receives [ $keyword ] (YOURLS passes action args as one array).
 */
function device_details_stats_table($keyword): void
{
    $keyword = yourls_sanitize_keyword(is_array($keyword) ? (string)reset($keyword) : (string)$keyword);
    if ($keyword === '') {
        return;
    }

    $table_log = YOURLS_DB_TABLE_LOG;
    $limit = (int)DEVICE_DETAILS_ROW_LIMIT;
    $clicks = yourls_get_db('read-device_details')->fetchObjects(
        "SELECT * FROM `$table_log` WHERE shorturl = :keyword ORDER BY click_id DESC LIMIT $limit",
        ['keyword' => $keyword]
    );

    if (!$clicks) {
        return;
    }

    $my_ip = yourls_get_IP();
    $lookups_left = DEVICE_DETAILS_LOOKUPS_PER_PAGE;
    $ip_info = [];
    $visits = [];

    foreach ($clicks as $click) {
        $ip = (string)$click->ip_address;

        // One lookup per unique IP, and only a few live lookups per page load.
        if (!array_key_exists($ip, $ip_info)) {
            $cached = device_details_cache_get($ip);
            if ($cached === null && $lookups_left > 0) {
                $lookups_left--;
                $ip_info[$ip] = device_details_ip_info($ip, true);
            } else {
                $ip_info[$ip] = $cached ?? [];
            }
        }
        $info = $ip_info[$ip];

        $ua = (string)$click->user_agent;
        $wb = new WhichBrowser\Parser($ua);

        // Local time of the click, from the visitor's timezone.
        $offset = isset($info['timezone']) ? device_details_timezone_offset((string)$info['timezone']) : 0;
        try {
            $local = new DateTime((string)$click->click_time, new DateTimeZone('UTC'));
            $local->modify($offset . ' minutes');
            $local_time = $local->format('Y-m-d H:i:s');
        } catch (Exception $e) {
            $local_time = '';
        }

        $type = (string)$wb->device->type;
        $referrer = (string)$click->referrer;

        $visits[] = [
            'utc' => (string)$click->click_time,
            'local' => $local_time,
            'tz' => isset($info['timezone']) ? device_details_gmt_offset($offset) : '',
            'country' => (string)$click->country_code,
            'city' => (string)($info['city'] ?? ''),
            'region' => (string)($info['region'] ?? ''),
            'ip' => $ip,
            'whois' => sprintf(DEVICE_DETAILS_WHOIS_URL, rawurlencode($ip)),
            'me' => $ip !== '' && $ip === $my_ip,
            'ua' => $ua,
            'browser' => (string)$wb->browser->toString(),
            'os' => (string)$wb->os->toString(),
            'model' => (string)$wb->device->getModel(),
            'vendor' => (string)$wb->device->getManufacturer(),
            'type' => $type,
            'engine' => (string)$wb->engine->getName(),
            'bot' => $type === DEVICE_DETAILS_BOT_TYPE,
            'referrer' => $referrer === DEVICE_DETAILS_DIRECT ? '' : $referrer,
        ];
    }

    $tab = DEVICE_DETAILS_TAB_ID;
    $json = json_encode(['visits' => $visits, 'limit' => $limit], DEVICE_DETAILS_JSON_FLAGS);
    $title = yourls_esc_html(yourls__('Visitors'));

    // The tab body renders here (inside "Traffic statistics"); the inline script moves it into its own
    // tab before infos.js binds the tab links on document ready.
    echo <<<HTML
<div id="$tab" class="tab dd-tab">
    <h2>$title</h2>
    <div class="dd" data-dd>
        <noscript><p>Enable JavaScript to see visitor details.</p></noscript>
    </div>
    <script type="application/json" class="dd-data">$json</script>
</div>
<script type="text/javascript">
(function ($) {
    var tab = $('#$tab');
    var share = $('#headers a[href="#stat_tab_share"]').closest('li');
    tab.insertAfter('#stat_tab_stats');
    var item = $('<li><a href="#$tab"><h2></h2></a></li>');
    item.find('h2').text(tab.children('h2').text());
    share.length ? item.insertBefore(share) : item.appendTo('#headers');
})(jQuery);
</script>

HTML;
}
