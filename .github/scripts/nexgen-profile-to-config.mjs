#!/usr/bin/env node

import fs from "node:fs";

const YAML_PLAIN_SCALAR_UNSAFE_PREFIX = /^[@`%&*!|>'",?:#{}\[\]-]/;
const YAML_AMBIGUOUS_LITERAL =
  /^(?:true|false|yes|no|on|off|null|~|[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+)$/i;

const [profilePath, defaultConfigPath, outputPath] = process.argv.slice(2);

if (!profilePath || !defaultConfigPath || !outputPath) {
  console.error("用法：node nexgen-profile-to-config.mjs <profile.yaml> <默认nexgen.config.yaml> <输出路径>");
  process.exit(1);
}

const profile = parseSimpleYaml(fs.readFileSync(profilePath, "utf8"));
const defaultConfig = parseSimpleYaml(fs.readFileSync(defaultConfigPath, "utf8"));
const profileConfig = record(profile.nexgen);
const legacyXboard = record(profile.xboard);
const profileUi = record(profileConfig.ui);
const profileUiVariant = Object.prototype.hasOwnProperty.call(profileUi, "variant")
  ? profileUi.variant
  : "legacy";
const profileUiColorScheme = Object.prototype.hasOwnProperty.call(profileUi, "color_scheme")
  ? profileUi.color_scheme
  : Object.prototype.hasOwnProperty.call(profileUi, "colorScheme")
    ? profileUi.colorScheme
    : "green";
const profileOverride = Object.keys(profileConfig).length > 0
  ? convertNexgenProfile(profileConfig)
  : convertXboardToNexgen(legacyXboard);
const mergedNexgen = deepMerge(record(defaultConfig.nexgen), profileOverride);
normalizeApiEncryptedUserAgent(mergedNexgen, profileOverride);
const nexgen = normalizeNexgenConfigDefaults(mergedNexgen, {
  uiVariant: profileUiVariant,
  uiColorScheme: profileUiColorScheme,
});

fs.writeFileSync(outputPath, toYaml({ nexgen }));

function convertNexgenProfile(nexgen) {
  const converted = record(nexgen);
  normalizeSubscriptionOverride(converted);
  normalizeSettingsOverride(converted);
  normalizeCloudDispatchOverride(converted);
  normalizeNextinEncryptionOverride(converted);
  const ui = {
    ...record(converted.ui),
  };
  if (Object.prototype.hasOwnProperty.call(ui, "variant")) {
    ui.variant = normalizeUiVariant(ui.variant);
  }
  if (Object.prototype.hasOwnProperty.call(ui, "hide_plans") || Object.prototype.hasOwnProperty.call(ui, "hidePlans")) {
    ui.hide_plans = boolOrUndefined(ui.hide_plans ?? ui.hidePlans);
    delete ui.hidePlans;
  }
  converted.ui = {
    ...ui,
    direct_message: normalizeDirectMessageOverride(ui.direct_message ?? ui.directMessage),
    telegram: normalizeTelegramOverride(record(converted.ui).telegram),
    utilities: normalizeUtilitiesOverride(record(converted.ui).utilities),
  };
  delete converted.ui.directMessage;
  return pruneEmpty(converted);
}

function convertXboardToNexgen(xboard) {
  const app = record(xboard.app);
  const ui = record(xboard.ui);
  const converted = {
    provider: text(xboard.provider),
    remote_config: record(xboard.remote_config),
    app: {
      title: text(app.title || xboard.title),
      logo: record(app.logo),
      auth_background: record(app.auth_background),
      app_icon: record(app.app_icon),
    },
    subscription_cache: record(xboard.subscription_cache),
    auto_offline: record(xboard.auto_offline || xboard.offline_mode),
    subscription: getSubscriptionOverride(xboard),
    settings: getSettingsOverride(xboard),
    security: record(xboard.security),
    cloud_dispatch: getCloudDispatchOverride(xboard),
    nextin_encryption: getNextinEncryptionOverride(xboard),
    registration_invite: record(xboard.registration_invite ?? xboard.registrationInvite),
    ui: {
      hide_traffic_details: boolOrUndefined(ui.hide_traffic_details),
      hide_node_status: boolOrUndefined(ui.hide_node_status),
      hide_plans: boolOrUndefined(ui.hide_plans ?? ui.hidePlans),
      hide_purchase_coupon: boolOrUndefined(ui.hide_purchase_coupon ?? ui.hidePurchaseCoupon),
      hide_plan_speed: boolOrUndefined(ui.hide_plan_speed ?? ui.hidePlanSpeed),
      hide_current_node_label: boolOrUndefined(ui.hide_current_node_label ?? ui.hideCurrentNodeLabel),
      hide_page_header_text: boolOrUndefined(ui.hide_page_header_text ?? ui.hidePageHeaderText),
      latency_reduction: record(ui.latency_reduction),
      notice: record(ui.notice),
      direct_message: normalizeDirectMessageOverride(ui.direct_message ?? ui.directMessage),
      checkin: record(ui.checkin),
      gift_card: record(ui.gift_card),
      telegram: normalizeTelegramOverride(ui.telegram),
      utilities: normalizeUtilitiesOverride(ui.utilities),
      proxy_groups: record(ui.proxy_groups),
    },
  };
  return pruneEmpty(converted);
}

function getSubscriptionOverride(config) {
  const subscription = {
    ...record(config.subscription),
  };
  normalizeAlias(subscription, "customDomain", "custom_domain");
  normalizeAlias(subscription, "customDomains", "custom_domains");
  normalizeAlias(subscription, "customDomainTimeoutSeconds", "custom_domain_timeout_seconds");
  normalizeAlias(subscription, "decryptKey", "decrypt_key");
  normalizeAlias(subscription, "userAgent", "user_agent");
  normalizeAlias(subscription, "exclusiveUserAgent", "exclusive_user_agent");
  normalizeAlias(subscription, "preferEncrypt", "prefer_encrypt");
  normalizeAlias(subscription, "useExclusiveMode", "use_exclusive_mode");

  // 严格按当前客户档案覆写订阅域名与敏感字段，禁止回落继承仓库默认模板中的测试域名/密钥。
  subscription.custom_domain = nullableTextOverride(subscription.custom_domain);
  subscription.custom_domains = normalizeStringList(subscription.custom_domains);
  subscription.decrypt_key = nullableTextOverride(subscription.decrypt_key);
  subscription.user_agent = nullableTextOverride(subscription.user_agent);

  delete subscription.customDomain;
  delete subscription.customDomains;
  delete subscription.customDomainTimeoutSeconds;
  delete subscription.decryptKey;
  delete subscription.userAgent;
  delete subscription.exclusiveUserAgent;
  delete subscription.preferEncrypt;
  delete subscription.useExclusiveMode;
  return subscription;
}

function normalizeSubscriptionOverride(config) {
  config.subscription = getSubscriptionOverride(config);
}

function getCloudDispatchOverride(config) {
  const hasSnake = Object.prototype.hasOwnProperty.call(config, "cloud_dispatch");
  const hasCamel = Object.prototype.hasOwnProperty.call(config, "cloudDispatch");
  if (!hasSnake && !hasCamel) return disabledCloudDispatchOverride();

  const cloudDispatch = {
    ...record(config.cloud_dispatch ?? config.cloudDispatch),
  };
  normalizeAlias(cloudDispatch, "enable", "enabled");
  normalizeAlias(cloudDispatch, "queryUrl", "query_url");
  normalizeAlias(cloudDispatch, "querySecret", "query_secret");
  normalizeAlias(cloudDispatch, "fallbackRetryMinutes", "fallback_retry_minutes");

  const auto = {
    ...record(cloudDispatch.auto),
  };
  normalizeAlias(auto, "enable", "enabled");
  normalizeAlias(auto, "intervalMinutes", "interval_minutes");
  delete auto.enable;
  delete auto.intervalMinutes;

  cloudDispatch.enabled = typeof cloudDispatch.enabled === "boolean" ? cloudDispatch.enabled : false;
  cloudDispatch.query_url = nullableTextOverride(cloudDispatch.query_url);
  cloudDispatch.query_secret = nullableTextOverride(cloudDispatch.query_secret);
  cloudDispatch.fallback_retry_minutes = cloudDispatch.fallback_retry_minutes ?? 5;
  cloudDispatch.auto = {
    ...auto,
    enabled: typeof auto.enabled === "boolean" ? auto.enabled : false,
    interval_minutes: auto.interval_minutes ?? 5,
  };
  delete cloudDispatch.enable;
  delete cloudDispatch.queryUrl;
  delete cloudDispatch.querySecret;
  delete cloudDispatch.fallbackRetryMinutes;
  return cloudDispatch;
}

function normalizeCloudDispatchOverride(config) {
  config.cloud_dispatch = getCloudDispatchOverride(config);
  delete config.cloudDispatch;
}

function getNextinEncryptionOverride(config) {
  const hasSnake = Object.prototype.hasOwnProperty.call(config, "nextin_encryption");
  const hasCamel = Object.prototype.hasOwnProperty.call(config, "nextinEncryption");
  if (!hasSnake && !hasCamel) return disabledNextinEncryptionOverride();

  const nextin = {
    ...record(config.nextin_encryption ?? config.nextinEncryption),
  };
  normalizeAlias(nextin, "enable", "enabled");
  normalizeAlias(nextin, "userAgent", "user_agent");
  normalizeAlias(nextin, "forceFlag", "force_flag");

  nextin.enabled = typeof nextin.enabled === "boolean" ? nextin.enabled : false;
  nextin.password = nullableTextOverride(nextin.password);
  nextin.user_agent = nullableTextOverride(nextin.user_agent);
  nextin.force_flag = nullableTextOverride(nextin.force_flag);
  nextin.strict = typeof nextin.strict === "boolean" ? nextin.strict : false;
  delete nextin.enable;
  delete nextin.userAgent;
  delete nextin.forceFlag;
  return nextin;
}

function normalizeNextinEncryptionOverride(config) {
  config.nextin_encryption = getNextinEncryptionOverride(config);
  delete config.nextinEncryption;
}

function disabledNextinEncryptionOverride() {
  return {
    enabled: false,
    password: null,
    user_agent: null,
    force_flag: null,
    strict: false,
  };
}

function getSettingsOverride(config) {
  const settings = {
    ...record(config.settings),
  };
  normalizeAlias(settings, "dnsOverrideDefault", "dns_override_default");
  normalizeAlias(settings, "autoTestAfterLogin", "auto_test_after_login");
  normalizeAlias(settings, "autoConnectOnStartup", "auto_connect_on_startup");
  normalizeAlias(settings, "logFileEnabled", "log_file_enabled");
  settings.dns_override_default = typeof settings.dns_override_default === "boolean" ? settings.dns_override_default : false;
  settings.auto_test_after_login = typeof settings.auto_test_after_login === "boolean" ? settings.auto_test_after_login : false;
  settings.auto_connect_on_startup = typeof settings.auto_connect_on_startup === "boolean" ? settings.auto_connect_on_startup : false;
  settings.log_file_enabled = typeof settings.log_file_enabled === "boolean" ? settings.log_file_enabled : true;
  delete settings.dnsOverrideDefault;
  delete settings.autoTestAfterLogin;
  delete settings.autoConnectOnStartup;
  delete settings.logFileEnabled;
  return settings;
}

function normalizeSettingsOverride(config) {
  config.settings = getSettingsOverride(config);
}

function disabledCloudDispatchOverride() {
  return {
    enabled: false,
    query_url: null,
    query_secret: null,
    fallback_retry_minutes: 5,
    auto: {
      enabled: false,
      interval_minutes: 5,
    },
  };
}

function normalizeAlias(target, oldKey, nextKey) {
  if (Object.prototype.hasOwnProperty.call(target, oldKey) && !Object.prototype.hasOwnProperty.call(target, nextKey)) {
    target[nextKey] = target[oldKey];
  }
}

function nullableTextOverride(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  return value;
}

function normalizeUtilitiesOverride(value) {
  const utilities = record(value);
  const popularApps = record(utilities.popular_apps);
  const tools = record(utilities.tools);
  const nextTools = {
    ...tools,
  };
  if (Object.prototype.hasOwnProperty.call(tools, "cf_speed") || Object.prototype.hasOwnProperty.call(tools, "cfSpeed")) {
    nextTools.cf_speed = normalizeCfSpeedOverride(tools.cf_speed ?? tools.cfSpeed);
  }
  delete nextTools.cfSpeed;
  return {
    ...utilities,
    tools: nextTools,
    popular_apps: {
      show_section: typeof popularApps.show_section === "boolean" ? popularApps.show_section : false,
      items: Array.isArray(popularApps.items) ? popularApps.items : [],
    },
  };
}

function normalizeTelegramOverride(value) {
  const telegram = {
    ...record(value),
  };
  normalizeAlias(telegram, "showButton", "show_button");
  normalizeAlias(telegram, "channelUrl", "url");
  normalizeAlias(telegram, "channel_url", "url");
  normalizeAlias(telegram, "groupUrl", "url");
  normalizeAlias(telegram, "group_url", "url");
  normalizeAlias(telegram, "link", "url");
  return {
    show_button: typeof telegram.show_button === "boolean" ? telegram.show_button : false,
    url: text(telegram.url),
  };
}

function normalizeNexgenConfigDefaults(config, options = {}) {
  const nexgen = record(config);
  normalizeSettingsOverride(nexgen);
  const ui = {
    ...record(nexgen.ui),
  };
  ui.variant = normalizeUiVariant(
    Object.prototype.hasOwnProperty.call(options, "uiVariant") ? options.uiVariant : ui.variant,
  );
  const uiColorSchemeValue = Object.prototype.hasOwnProperty.call(options, "uiColorScheme")
    ? options.uiColorScheme
    : (ui.color_scheme ?? ui.colorScheme);
  ui.color_scheme = normalizeUiColorScheme(uiColorSchemeValue);
  delete ui.colorScheme;
  ui.telegram = normalizeTelegramOverride(ui.telegram);
  ui.direct_message = normalizeDirectMessageOverride(ui.direct_message ?? ui.directMessage);
  delete ui.directMessage;
  nexgen.ui = ui;
  return nexgen;
}

function normalizeDirectMessageOverride(value) {
  const dm = {
    ...record(value),
  };
  normalizeAlias(dm, "enable", "enabled");
  normalizeAlias(dm, "pollIntervalSeconds", "poll_interval_seconds");
  const rawSeconds = Number(dm.poll_interval_seconds);
  const pollIntervalSeconds = Number.isFinite(rawSeconds)
    ? Math.min(600, Math.max(15, Math.trunc(rawSeconds)))
    : 60;
  return {
    enabled: typeof dm.enabled === "boolean" ? dm.enabled : false,
    poll_interval_seconds: pollIntervalSeconds,
  };
}

function normalizeApiEncryptedUserAgent(config, profileOverride) {
  const profileSecurity = record(profileOverride.security);
  const profileUserAgents = record(profileSecurity.user_agents ?? profileSecurity.userAgents);
  const hasSnakeCaseValue = Object.prototype.hasOwnProperty.call(profileUserAgents, "api_encrypted");
  const hasCamelCaseValue = Object.prototype.hasOwnProperty.call(profileUserAgents, "apiEncrypted");
  const apiEncryptedUserAgent = hasSnakeCaseValue
    ? text(profileUserAgents.api_encrypted)
    : hasCamelCaseValue
      ? text(profileUserAgents.apiEncrypted)
      : "";

  const security = record(config.security);
  const userAgents = {
    ...record(security.user_agents ?? security.userAgents),
    api_encrypted: apiEncryptedUserAgent,
  };
  delete userAgents.apiEncrypted;
  delete security.userAgents;
  security.user_agents = userAgents;
  config.security = security;
}

function normalizeUiVariant(value) {
  return text(value).toLowerCase() === "new" ? "new" : "legacy";
}

function normalizeUiColorScheme(value) {
  const normalized = text(value).toLowerCase();
  return ["green", "blue", "purple", "orange", "teal", "cyan", "rose", "indigo"].includes(normalized)
    ? normalized
    : "green";
}

function normalizeCfSpeedOverride(value) {
  const cfSpeed = {
    ...record(value),
  };
  normalizeAlias(cfSpeed, "showButton", "show_button");
  normalizeAlias(cfSpeed, "targetDomains", "target_domains");

  const autoReplace = {
    ...record(cfSpeed.auto_replace ?? cfSpeed.autoReplace),
  };
  normalizeAlias(autoReplace, "intervalMinutes", "interval_minutes");

  cfSpeed.show_button = typeof cfSpeed.show_button === "boolean" ? cfSpeed.show_button : true;
  cfSpeed.target_domains = normalizeStringList(cfSpeed.target_domains);
  cfSpeed.auto_replace = {
    ...autoReplace,
    enabled: typeof autoReplace.enabled === "boolean" ? autoReplace.enabled : false,
    interval_minutes: normalizeIntervalMinutes(autoReplace.interval_minutes, 1440),
  };
  delete cfSpeed.showButton;
  delete cfSpeed.targetDomains;
  delete cfSpeed.autoReplace;
  delete cfSpeed.auto_replace.intervalMinutes;
  return cfSpeed;
}

function normalizeStringList(value) {
  if (typeof value === "string") {
    value = value.split(/[,\n]/);
  }
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const item of value) {
    const textValue = text(item);
    if (!textValue || seen.has(textValue)) continue;
    seen.add(textValue);
    result.push(textValue);
  }
  return result;
}

function normalizeIntervalMinutes(value, fallback) {
  const parsed = Number.parseInt(value ?? fallback, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, 1440);
}

function deepMerge(base, override) {
  if (Array.isArray(base) || Array.isArray(override)) {
    return override === undefined ? base : override;
  }
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return override === undefined || override === "" ? base : override;
  }
  const result = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    result[key] = deepMerge(result[key], value);
  }
  return result;
}

function pruneEmpty(value) {
  if (Array.isArray(value)) {
    return value.map(pruneEmpty);
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    const pruned = pruneEmpty(item);
    if (pruned === undefined) continue;
    if (pruned === "" || (isPlainObject(pruned) && Object.keys(pruned).length === 0)) continue;
    result[key] = pruned;
  }
  return result;
}

function record(value) {
  return isPlainObject(value) ? value : {};
}

function text(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

function boolOrUndefined(value) {
  return typeof value === "boolean" ? value : undefined;
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function parseSimpleYaml(source) {
  const lines = source.split(/\r?\n/);
  const root = {};
  const stack = [{ indent: -1, value: root }];

  for (let index = 0; index < lines.length; index += 1) {
    const parsedLine = parseLine(lines[index]);
    if (!parsedLine) continue;

    const { indent, trimmed } = parsedLine;
    while (stack.length > 1 && indent <= stack.at(-1).indent) {
      stack.pop();
    }

    const parent = stack.at(-1).value;
    if (trimmed.startsWith("- ")) {
      if (!Array.isArray(parent)) continue;
      const itemText = trimmed.slice(2).trim();
      if (!itemText) {
        const item = {};
        parent.push(item);
        stack.push({ indent, value: item });
        continue;
      }

      const pair = splitKeyValue(itemText);
      if (!pair) {
        parent.push(parseScalar(itemText));
        continue;
      }

      const item = {};
      parent.push(item);
      const assigned = assignKeyValue(item, pair.key, pair.value, lines, index, indent);
      stack.push({ indent, value: assigned && typeof assigned === "object" ? assigned : item });
      continue;
    }

    if (Array.isArray(parent)) continue;
    const pair = splitKeyValue(trimmed);
    if (!pair) continue;

    const assigned = assignKeyValue(parent, pair.key, pair.value, lines, index, indent);
    if (assigned && typeof assigned === "object") {
      stack.push({ indent, value: assigned });
    }
  }

  return root;
}

function assignKeyValue(target, key, value, lines, index, indent) {
  if (value) {
    target[key] = parseScalar(value);
    return undefined;
  }

  const next = findNextLine(lines, index + 1);
  if (!next || next.indent <= indent) {
    target[key] = "";
    return undefined;
  }

  const nested = next.trimmed.startsWith("- ") ? [] : {};
  target[key] = nested;
  return nested;
}

function parseLine(line) {
  const withoutComment = stripComment(line);
  if (!withoutComment.trim()) return null;
  return {
    indent: withoutComment.match(/^ */)?.[0].length ?? 0,
    trimmed: withoutComment.trim(),
  };
}

function findNextLine(lines, startIndex) {
  for (let index = startIndex; index < lines.length; index += 1) {
    const parsedLine = parseLine(lines[index]);
    if (parsedLine) return parsedLine;
  }
  return null;
}

function splitKeyValue(value) {
  const separatorIndex = value.search(/:\s|:$/);
  if (separatorIndex < 0) return null;
  return {
    key: value.slice(0, separatorIndex).trim(),
    value: value.slice(separatorIndex + 1).trim(),
  };
}

function parseScalar(value) {
  if (!value) return "";
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  if (value === "[]") return [];
  if (value === "{}") return {};
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function stripComment(line) {
  let quote = "";
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if ((char === '"' || char === "'") && line[index - 1] !== "\\") {
      quote = quote === char ? "" : quote || char;
      continue;
    }
    if (char === "#" && !quote) {
      return line.slice(0, index);
    }
  }
  return line;
}

function toYaml(value, indent = 0) {
  if (!isPlainObject(value)) return "";
  const spaces = " ".repeat(indent);
  const lines = [];
  for (const [key, item] of Object.entries(value)) {
    if (Array.isArray(item)) {
      lines.push(`${spaces}${key}:`);
      if (item.length === 0) continue;
      for (const entry of item) {
        if (isPlainObject(entry)) {
          lines.push(...formatSequenceObject(entry, indent + 2));
        } else {
          lines.push(`${spaces}  - ${formatScalar(entry)}`);
        }
      }
      continue;
    }
    if (isPlainObject(item)) {
      lines.push(`${spaces}${key}:`);
      lines.push(toYaml(item, indent + 2).replace(/\n$/, ""));
      continue;
    }
    lines.push(`${spaces}${key}: ${formatScalar(item)}`);
  }
  return `${lines.join("\n")}\n`;
}

function formatScalar(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  const textValue = String(value);
  if (textValue === "") return "";
  if (
    /^[A-Za-z0-9_./:@?=&%,+ -]+$/.test(textValue)
    && !/^\s|\s$/.test(textValue)
    && !YAML_PLAIN_SCALAR_UNSAFE_PREFIX.test(textValue)
    && !textValue.includes(": ")
    && !textValue.endsWith(":")
    && !textValue.includes(" #")
    && !YAML_AMBIGUOUS_LITERAL.test(textValue)
  ) {
    return textValue;
  }
  return JSON.stringify(textValue);
}

function formatSequenceObject(value, indent) {
  const spaces = " ".repeat(indent);
  const childSpaces = " ".repeat(indent + 2);
  const entries = Object.entries(value);
  if (entries.length === 0) {
    return [`${spaces}- {}`];
  }
  const lines = [];
  entries.forEach(([key, item], index) => {
    const prefix = index === 0 ? `${spaces}- ` : childSpaces;
    if (Array.isArray(item)) {
      lines.push(`${prefix}${key}:`);
      if (item.length === 0) return;
      for (const entry of item) {
        if (isPlainObject(entry)) {
          lines.push(...formatSequenceObject(entry, indent + 4));
        } else {
          lines.push(`${" ".repeat(indent + 4)}- ${formatScalar(entry)}`);
        }
      }
      return;
    }
    if (isPlainObject(item)) {
      lines.push(`${prefix}${key}:`);
      lines.push(toYaml(item, indent + 4).replace(/\n$/, ""));
      return;
    }
    lines.push(`${prefix}${key}: ${formatScalar(item)}`);
  });
  return lines;
}
