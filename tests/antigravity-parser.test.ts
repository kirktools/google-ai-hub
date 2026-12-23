import assert from 'node:assert/strict';
import test from 'node:test';
import { antigravityParser } from '../src/content/parsers/antigravity';
import { BENEFIT_CATALOG } from '../src/shared/plans';

interface MockElement {
  innerText?: string;
  textContent?: string;
  disabled?: boolean;
  hidden?: boolean;
  ariaHidden?: string;
  ariaDisabled?: string;
  style?: { display?: string; visibility?: string };
  clicked?: number;
  click: () => void;
  getAttribute: (name: string) => string | null;
  querySelector: (selector: string) => MockElement | null;
}

function createMockElement(opts: {
  innerText?: string;
  textContent?: string;
  disabled?: boolean;
  hidden?: boolean;
  ariaHidden?: string;
  ariaDisabled?: string;
  style?: { display?: string; visibility?: string };
  onClick?: () => void;
  children?: Record<string, MockElement | null>;
} = {}): MockElement {
  const el: MockElement = {
    innerText: opts.innerText ?? opts.textContent ?? '',
    textContent: opts.textContent ?? opts.innerText ?? '',
    disabled: opts.disabled ?? false,
    hidden: opts.hidden ?? false,
    ariaHidden: opts.ariaHidden,
    ariaDisabled: opts.ariaDisabled,
    style: opts.style,
    clicked: 0,
    click() {
      el.clicked = (el.clicked ?? 0) + 1;
      opts.onClick?.();
    },
    getAttribute(name: string) {
      if (name === 'aria-disabled') return el.ariaDisabled ?? null;
      if (name === 'aria-hidden') return el.ariaHidden ?? null;
      return null;
    },
    querySelector(selector: string) {
      return opts.children?.[selector] ?? null;
    },
  };
  return el;
}

function createMockDoc(opts: {
  bodyText?: string;
  dialogs?: MockElement[];
  selectors?: Record<string, MockElement | null>;
}): Document {
  const selectors = opts.selectors ?? {};
  const dialogs = opts.dialogs ?? [];
  return {
    body: {
      innerText: opts.bodyText ?? '',
      textContent: opts.bodyText ?? '',
    },
    querySelector(selector: string) {
      if (selector === '[role="dialog"]') return dialogs[0] ?? null;
      return selectors[selector] ?? null;
    },
    querySelectorAll(selector: string) {
      if (selector === '[role="dialog"]') return dialogs;
      const single = selectors[selector];
      return single ? [single] : [];
    },
  } as unknown as Document;
}

const USAGE_URL = 'https://antigravity.google.com/remote?settingsOpen=true&settingsScreen=Usage';

test('antigravity baseUrl points to settingsScreen=Usage', () => {
  assert.equal(BENEFIT_CATALOG.antigravity.baseUrl, USAGE_URL);
});

test('antigravityParser parses new Usage screen without legacy Models & Usage heading', () => {
  const usageText = [
    'Usage',
    'Manage your plan, model quota, and credits.',
    'Plan',
    'Your plan: Google AI Pro',
    'Gemini Models',
    'Weekly Limit Remaining',
    'You have used some of your weekly limit, it will fully refresh in 4 days, 17 hours.',
    '89%',
    'Five Hour Limit Remaining',
    'You have used some of your 5-hour limit, it will fully refresh in 4 hours, 57 minutes.',
    '98%',
    'Claude and GPT models',
    'Weekly Limit Remaining',
    '100%',
    'Five Hour Limit Remaining',
    '100%',
  ].join('\n');

  const quotaSection = createMockElement({ textContent: usageText });
  const dialog = createMockElement({
    innerText: usageText,
    textContent: usageText,
    children: { '[data-testid="models-quota-section"]': quotaSection },
  });
  const doc = createMockDoc({
    bodyText: usageText,
    dialogs: [dialog],
    selectors: { '[data-testid="models-quota-section"]': quotaSection },
  });

  const result = antigravityParser.parse(doc, USAGE_URL);
  assert.equal(result.status, 'synced');
  assert.deepEqual(result.planHint, { planId: 'pro', rawName: 'Google AI Pro' });
  assert.equal(result.metrics.percent, 2);
  assert.equal(result.metrics.secondaryPercent, 11);
  assert.equal(result.metrics.remainingValue, 98);
  assert.equal(result.metrics.primaryText, 'Gemini 5h 剩 98% · 每周剩 89%');
  assert.equal(result.metrics.secondaryText, 'Claude / GPT 模型：5h 剩 100% · 每周剩 100%');
  assert.equal(result.metrics.resetInfo, '5h 重置：4 小时 57 分后 · 每周重置：4 天 17 小时后');
});

test('antigravityParser keeps backward compatibility with legacy Models & Usage heading', () => {
  const legacyText = [
    'Models & Usage',
    'Your plan: Google AI Ultra',
    'Gemini Models',
    'Weekly Limit Remaining 75%',
    'Five Hour Limit Remaining 90%',
  ].join('\n');

  const dialog = createMockElement({ innerText: legacyText, textContent: legacyText });
  const doc = createMockDoc({ bodyText: legacyText, dialogs: [dialog] });

  const result = antigravityParser.parse(doc, USAGE_URL);
  assert.equal(result.status, 'synced');
  assert.deepEqual(result.planHint, { planId: 'ultra_5x', rawName: 'Google AI Ultra' });
  assert.equal(result.metrics.percent, 10);
  assert.equal(result.metrics.secondaryPercent, 25);
});

test('antigravityParser reports fallback_dialog_wrong_tab on Models tab even when sidebar has Usage button', () => {
  const modelsTabText = 'PREFERENCES General Models Usage Permissions\nModels\nConfigure default models.';
  const dialog = createMockElement({ innerText: modelsTabText, textContent: modelsTabText });
  const doc = createMockDoc({ bodyText: modelsTabText, dialogs: [dialog] });

  const result = antigravityParser.parse(doc, USAGE_URL);
  assert.equal(result.status, 'fallback');
  assert.equal(result.debugInfo?.reason, 'fallback_dialog_wrong_tab');
});

test('prepareForActiveSync clicks settings-nav-item-Usage instead of Models when both exist', async () => {
  const modelsTabText = 'PREFERENCES General Models Usage\nModels\nConfigure default models.';
  const usageLoadedText =
    'Usage\nManage your plan, model quota, and credits.\nGemini Models\nWeekly Limit Remaining 88%\nFive Hour Limit Remaining 95%';

  const dialog = createMockElement({ innerText: modelsTabText, textContent: modelsTabText });
  const modelsBtn = createMockElement({ textContent: 'Models' });
  const usageBtn = createMockElement({
    textContent: 'Usage',
    onClick: () => {
      dialog.innerText = usageLoadedText;
      dialog.textContent = usageLoadedText;
    },
  });

  const doc = createMockDoc({
    bodyText: modelsTabText,
    dialogs: [dialog],
    selectors: {
      'button[data-testid="settings-nav-item-Models"]': modelsBtn,
      'button[data-testid="settings-nav-item-Usage"]': usageBtn,
    },
  });

  await antigravityParser.prepareForActiveSync?.(doc);
  assert.equal(usageBtn.clicked, 1);
  assert.equal(modelsBtn.clicked, 0);
});

test('prepareForActiveSync stays on Usage tab while quotas load and does not click Models', async () => {
  const loadingText = 'Usage\nManage your plan, model quota, and credits.\nPlan\nYour plan: Google AI Pro';
  const loadedText = `${loadingText}\nGemini Models\nWeekly Limit Remaining 80%\nFive Hour Limit Remaining 92%`;

  const quotaSection = createMockElement({ textContent: loadingText });
  const dialog = createMockElement({
    innerText: loadingText,
    textContent: loadingText,
    children: { '[data-testid="models-quota-section"]': quotaSection },
  });
  const modelsBtn = createMockElement({ textContent: 'Models' });
  const usageBtn = createMockElement({ textContent: 'Usage' });

  const doc = createMockDoc({
    bodyText: loadingText,
    dialogs: [dialog],
    selectors: {
      '[data-testid="models-quota-section"]': quotaSection,
      'button[data-testid="settings-nav-item-Models"]': modelsBtn,
      'button[data-testid="settings-nav-item-Usage"]': usageBtn,
    },
  });

  setTimeout(() => {
    dialog.innerText = loadedText;
    dialog.textContent = loadedText;
  }, 50);

  await antigravityParser.prepareForActiveSync?.(doc);
  assert.equal(modelsBtn.clicked, 0);
  assert.equal(usageBtn.clicked, 0);
});

test('antigravityParser preserves line breaks while loading so upgrade CTA does not misclassify plan', () => {
  const loadingText = [
    'Usage',
    'Manage your plan, model quota, and credits.',
    'Plan',
    'Your plan: Google AI Pro',
    'You can upgrade to a Google AI Ultra plan to receive higher rate limits.',
  ].join('\n');

  const quotaSection = createMockElement({ textContent: '' });
  const dialog = createMockElement({
    innerText: loadingText,
    textContent: loadingText,
    children: { '[data-testid="models-quota-section"]': quotaSection },
  });
  const doc = createMockDoc({
    bodyText: loadingText,
    dialogs: [dialog],
    selectors: { '[data-testid="models-quota-section"]': quotaSection },
  });

  const result = antigravityParser.parse(doc, USAGE_URL);
  assert.equal(result.status, 'fallback');
  assert.deepEqual(result.planHint, { planId: 'pro', rawName: 'Google AI Pro' });
});

test('prepareForActiveSync ignores hidden models-quota-section and clicks Usage tab', async () => {
  const modelsTabText = 'PREFERENCES General Models Usage\nModels\nConfigure default models.';
  const usageLoadedText =
    'Usage\nManage your plan, model quota, and credits.\nGemini Models\nWeekly Limit Remaining 85%\nFive Hour Limit Remaining 94%';

  const hiddenQuotaSection = createMockElement({
    textContent: '',
    hidden: true,
    style: { display: 'none' },
  });
  const dialog = createMockElement({
    innerText: modelsTabText,
    textContent: modelsTabText,
    children: { '[data-testid="models-quota-section"]': hiddenQuotaSection },
  });
  const usageBtn = createMockElement({
    textContent: 'Usage',
    onClick: () => {
      hiddenQuotaSection.hidden = false;
      hiddenQuotaSection.style = { display: 'block' };
      dialog.innerText = usageLoadedText;
      dialog.textContent = usageLoadedText;
    },
  });

  const doc = createMockDoc({
    bodyText: modelsTabText,
    dialogs: [dialog],
    selectors: {
      '[data-testid="models-quota-section"]': hiddenQuotaSection,
      'button[data-testid="settings-nav-item-Usage"]': usageBtn,
    },
  });

  await antigravityParser.prepareForActiveSync?.(doc);
  assert.equal(usageBtn.clicked, 1);
});
