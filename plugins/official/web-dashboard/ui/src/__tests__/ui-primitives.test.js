// @vitest-environment happy-dom
// Behavior tests for the 10 Ui* primitives (mounted, not source-scraped).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';

const copyTextMock = vi.hoisted(() => vi.fn(() => true));
vi.mock('../store.js', () => ({ copyText: copyTextMock }));

import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';
import UiFactList from '../components/ui/UiFactList.vue';
import UiStatCard from '../components/ui/UiStatCard.vue';

beforeEach(() => {
  copyTextMock.mockClear();
});

describe('UiButton', () => {
  it('renders slot text inside a type=button element with default secondary/sm classes', () => {
    const w = mount(UiButton, { slots: { default: 'Save' } });
    const btn = w.find('button');
    expect(btn.attributes('type')).toBe('button');
    expect(btn.classes()).toContain('ui-btn--secondary');
    expect(btn.classes()).toContain('ui-btn--sm');
    expect(btn.text()).toBe('Save');
    expect(btn.classes()).not.toContain('is-icon-only');
  });

  it.each(['primary', 'secondary', 'outline', 'ghost', 'danger'])('applies variant class for %s', (variant) => {
    const w = mount(UiButton, { props: { variant }, slots: { default: 'x' } });
    expect(w.find('button').classes()).toContain(`ui-btn--${variant}`);
  });

  it.each(['xs', 'sm', 'md'])('applies size class for %s', (size) => {
    const w = mount(UiButton, { props: { size }, slots: { default: 'x' } });
    expect(w.find('button').classes()).toContain(`ui-btn--${size}`);
  });

  it('loading disables the button, shows spinner, sets aria-busy and swallows clicks', async () => {
    const w = mount(UiButton, { props: { loading: true }, slots: { default: 'Go' } });
    const btn = w.find('button');
    expect(btn.attributes('disabled')).toBeDefined();
    expect(btn.attributes('aria-busy')).toBe('true');
    expect(btn.classes()).toContain('is-loading');
    expect(w.find('i.pi-spinner').exists()).toBe(true);
    await btn.trigger('click');
    expect(w.emitted('click')).toBeUndefined();
  });

  it('icon-only (no slot) flags is-icon-only and exposes the aria-label', () => {
    const w = mount(UiButton, { props: { icon: 'pi-copy', ariaLabel: 'Copy id' } });
    const btn = w.find('button');
    expect(btn.classes()).toContain('is-icon-only');
    expect(btn.attributes('aria-label')).toBe('Copy id');
    expect(w.find('i.pi.pi-copy').exists()).toBe(true);
    expect(w.find('.ui-btn__label').exists()).toBe(false);
  });

  it('icon-only falls back to title for aria-label', () => {
    const w = mount(UiButton, { props: { icon: 'pi-copy', title: 'Copy' } });
    expect(w.find('button').attributes('aria-label')).toBe('Copy');
    expect(w.find('button').attributes('title')).toBe('Copy');
  });

  it('active toggles aria-pressed and is-active; block toggles is-block', () => {
    const w = mount(UiButton, { props: { active: true, block: true }, slots: { default: 'x' } });
    const btn = w.find('button');
    expect(btn.attributes('aria-pressed')).toBe('true');
    expect(btn.classes()).toEqual(expect.arrayContaining(['is-active', 'is-block']));
  });

  it('emits native click when enabled and not when disabled', async () => {
    const onClick = vi.fn();
    const enabled = mount(UiButton, { attrs: { onClick }, slots: { default: 'x' } });
    await enabled.find('button').trigger('click');
    expect(onClick).toHaveBeenCalledTimes(1);

    const onClick2 = vi.fn();
    const disabled = mount(UiButton, { props: { disabled: true }, attrs: { onClick: onClick2 }, slots: { default: 'x' } });
    await disabled.find('button').trigger('click');
    expect(onClick2).not.toHaveBeenCalled();
  });

  it('renders the right icon only when not loading', () => {
    const w = mount(UiButton, { props: { iconRight: 'pi-angle-right' }, slots: { default: 'Next' } });
    expect(w.find('i.pi-angle-right').exists()).toBe(true);
    const l = mount(UiButton, { props: { iconRight: 'pi-angle-right', loading: true }, slots: { default: 'Next' } });
    expect(l.find('i.pi-angle-right').exists()).toBe(false);
  });
});

describe('UiSegmented', () => {
  const options = [
    { value: 'a', label: 'Alpha' },
    { value: 'b', label: 'Beta', count: 3 },
    { value: 'c', label: 'Gamma', disabled: true },
  ];

  it('renders a tablist with the active tab selected and counts shown', () => {
    const w = mount(UiSegmented, { props: { modelValue: 'b', options } });
    expect(w.find('[role=tablist]').exists()).toBe(true);
    const tabs = w.findAll('[role=tab]');
    expect(tabs).toHaveLength(3);
    expect(tabs[1].attributes('aria-selected')).toBe('true');
    expect(tabs[1].attributes('tabindex')).toBe('0');
    expect(tabs[0].attributes('tabindex')).toBe('-1');
    expect(tabs[1].classes()).toContain('is-active');
    expect(tabs[1].find('.ui-seg__cnt').text()).toBe('3');
  });

  it('click emits update:modelValue; disabled tab never emits', async () => {
    const w = mount(UiSegmented, { props: { modelValue: 'a', options } });
    const tabs = w.findAll('[role=tab]');
    await tabs[1].trigger('click');
    expect(w.emitted('update:modelValue')).toEqual([['b']]);
    await tabs[2].trigger('click');
    expect(w.emitted('update:modelValue')).toEqual([['b']]);
  });

  it('ArrowRight / ArrowLeft move selection and skip disabled options with wraparound', async () => {
    const w = mount(UiSegmented, { props: { modelValue: 'a', options }, attachTo: document.body });
    const tabs = w.findAll('[role=tab]');
    await tabs[0].trigger('keydown', { key: 'ArrowRight' });
    expect(w.emitted('update:modelValue').at(-1)).toEqual(['b']);
    // from Beta, ArrowRight must skip the disabled Gamma and wrap to Alpha
    await tabs[1].trigger('keydown', { key: 'ArrowRight' });
    expect(w.emitted('update:modelValue').at(-1)).toEqual(['a']);
    // from Alpha, ArrowLeft wraps backwards past disabled Gamma to Beta
    await tabs[0].trigger('keydown', { key: 'ArrowLeft' });
    expect(w.emitted('update:modelValue').at(-1)).toEqual(['b']);
    w.unmount();
  });

  it('Home / End jump to the first / last enabled option; other keys are ignored', async () => {
    const w = mount(UiSegmented, { props: { modelValue: 'b', options }, attachTo: document.body });
    const tabs = w.findAll('[role=tab]');
    await tabs[1].trigger('keydown', { key: 'Home' });
    expect(w.emitted('update:modelValue').at(-1)).toEqual(['a']);
    const before = w.emitted('update:modelValue').length;
    await tabs[1].trigger('keydown', { key: 'x' });
    expect(w.emitted('update:modelValue').length).toBe(before);
    w.unmount();
  });
});

describe('UiChipGroup', () => {
  const options = [
    { value: 'all', label: 'All' },
    { value: 'x', label: 'X', count: 2 },
    { value: 'y', label: 'Y' },
  ];

  it('single mode emits the clicked value and marks only the match pressed', async () => {
    const w = mount(UiChipGroup, { props: { modelValue: 'x', options } });
    const chips = w.findAll('button.ui-chip');
    expect(chips.map((c) => c.attributes('aria-pressed'))).toEqual(['false', 'true', 'false']);
    expect(chips[1].find('.ui-chip__cnt').text()).toBe('2');
    await chips[2].trigger('click');
    expect(w.emitted('update:modelValue')).toEqual([['y']]);
  });

  it('multiple mode toggles values on and off', async () => {
    const w = mount(UiChipGroup, { props: { modelValue: ['x'], options, multiple: true } });
    const chips = w.findAll('button.ui-chip');
    await chips[2].trigger('click');
    expect(w.emitted('update:modelValue').at(-1)).toEqual([['x', 'y']]);
    await chips[1].trigger('click');
    expect(w.emitted('update:modelValue').at(-1)).toEqual([[]]);
  });

  it('multiple mode: the all chip is active when empty and clicking it clears the selection', async () => {
    const w = mount(UiChipGroup, { props: { modelValue: [], options, multiple: true } });
    const chips = w.findAll('button.ui-chip');
    expect(chips[0].attributes('aria-pressed')).toBe('true');
    await w.setProps({ modelValue: ['y'] });
    expect(w.findAll('button.ui-chip')[0].attributes('aria-pressed')).toBe('false');
    await w.findAll('button.ui-chip')[0].trigger('click');
    expect(w.emitted('update:modelValue').at(-1)).toEqual([[]]);
  });
});

describe('UiSearchInput', () => {
  it('emits update:modelValue on input', async () => {
    const w = mount(UiSearchInput, { props: { modelValue: '', placeholder: 'Find' } });
    const input = w.find('input');
    expect(input.attributes('aria-label')).toBe('Find');
    await input.setValue('miku');
    expect(w.emitted('update:modelValue').at(-1)).toEqual(['miku']);
  });

  it('shows the clear button only with content; clear emits empty value and clear', async () => {
    const empty = mount(UiSearchInput, { props: { modelValue: '' } });
    expect(empty.find('.ui-search-box__clear').exists()).toBe(false);

    const w = mount(UiSearchInput, { props: { modelValue: 'abc' } });
    const clear = w.find('.ui-search-box__clear');
    expect(clear.exists()).toBe(true);
    await clear.trigger('click');
    expect(w.emitted('update:modelValue').at(-1)).toEqual(['']);
    expect(w.emitted('clear')).toHaveLength(1);
  });

  it('clearable=false hides the clear button', () => {
    const w = mount(UiSearchInput, { props: { modelValue: 'abc', clearable: false } });
    expect(w.find('.ui-search-box__clear').exists()).toBe(false);
  });

  it('Enter emits submit with the current value', async () => {
    const w = mount(UiSearchInput, { props: { modelValue: 'query' } });
    await w.find('input').trigger('keydown', { key: 'Enter' });
    expect(w.emitted('submit')).toEqual([['query']]);
  });

  it('loading swaps the icon to a spinner; shortcut hint hides once there is a value', async () => {
    const w = mount(UiSearchInput, { props: { modelValue: '', loading: true, shortcut: '/' } });
    expect(w.find('.ui-search-box__ico').classes()).toContain('pi-spinner');
    expect(w.find('kbd').text()).toBe('/');
    await w.setProps({ modelValue: 'x' });
    expect(w.find('kbd').exists()).toBe(false);
  });
});

describe('UiPageHeader', () => {
  it('renders the title as h1 with optional subtitle and numeric badge', () => {
    const w = mount(UiPageHeader, { props: { title: 'Friends', subtitle: 'All of them', badge: 12 } });
    expect(w.find('h1').text()).toBe('Friends');
    expect(w.find('.ui-page-header__sub').text()).toBe('All of them');
    expect(w.find('.ui-badge').text()).toBe('12');
  });

  it('a zero badge still renders; null/empty badge does not', () => {
    expect(mount(UiPageHeader, { props: { title: 't', badge: 0 } }).find('.ui-badge').exists()).toBe(true);
    expect(mount(UiPageHeader, { props: { title: 't' } }).find('.ui-badge').exists()).toBe(false);
    expect(mount(UiPageHeader, { props: { title: 't', badge: '' } }).find('.ui-badge').exists()).toBe(false);
  });

  it('renders actions and toolbar slots only when provided', () => {
    const bare = mount(UiPageHeader, { props: { title: 't' } });
    expect(bare.find('.ui-page-header__actions').exists()).toBe(false);
    expect(bare.find('.ui-toolbar').exists()).toBe(false);

    const w = mount(UiPageHeader, {
      props: { title: 't' },
      slots: { actions: '<button id="act">Act</button>', toolbar: '<span id="tb">Tools</span>' },
    });
    expect(w.find('.ui-page-header__actions #act').exists()).toBe(true);
    expect(w.find('.ui-toolbar #tb').exists()).toBe(true);
  });

  it('loading replaces the icon with a spinner', () => {
    const w = mount(UiPageHeader, { props: { title: 't', icon: 'pi-users', loading: true } });
    expect(w.find('.ui-page-header__icon i').classes()).toContain('pi-spinner');
    const idle = mount(UiPageHeader, { props: { title: 't', icon: 'pi-users' } });
    expect(idle.find('.ui-page-header__icon i').classes()).toContain('pi-users');
  });
});

describe('UiAvatar', () => {
  const VRC = 'https://api.vrchat.cloud/api/1/image/file_abc/1/256';

  it('routes VRChat CDN images through the image proxy and sets alt from name', () => {
    const w = mount(UiAvatar, { props: { src: VRC, name: 'Miku' } });
    const img = w.find('img');
    expect(img.exists()).toBe(true);
    expect(img.attributes('src')).toBe('/api/dashboard/image-proxy?url=' + encodeURIComponent(VRC));
    expect(img.attributes('alt')).toBe('Miku');
  });

  it('leaves non-VRChat URLs untouched', () => {
    const w = mount(UiAvatar, { props: { src: 'https://example.com/a.png', name: 'Ex' } });
    expect(w.find('img').attributes('src')).toBe('https://example.com/a.png');
  });

  it('without src shows the uppercase initial fallback and no img', () => {
    const w = mount(UiAvatar, { props: { name: 'alice' } });
    expect(w.find('img').exists()).toBe(false);
    expect(w.find('.ui-avatar__fallback').text()).toBe('A');
  });

  it('empty name falls back to a question mark', () => {
    const w = mount(UiAvatar, { props: {} });
    expect(w.find('.ui-avatar__fallback').text()).toBe('?');
  });

  it('@error swaps to the initial fallback; changing src resets the failure', async () => {
    const w = mount(UiAvatar, { props: { src: VRC, name: 'bob' } });
    await w.find('img').trigger('error');
    expect(w.find('img').exists()).toBe(false);
    expect(w.find('.ui-avatar__fallback').text()).toBe('B');

    await w.setProps({ src: VRC + '?v=2' });
    expect(w.find('img').exists()).toBe(true);
    expect(w.find('.ui-avatar__fallback').exists()).toBe(false);
  });

  it('size maps to pixel dimensions (token and numeric)', () => {
    expect(mount(UiAvatar, { props: { name: 'a', size: 'xl' } }).attributes('style')).toContain('width: 72px');
    expect(mount(UiAvatar, { props: { name: 'a', size: 30 } }).attributes('style')).toContain('width: 30px');
  });

  it('status and online props produce the presence dot class', () => {
    expect(mount(UiAvatar, { props: { name: 'a', status: 'join me' } }).find('.ui-avatar__dot').classes()).toContain('s-joinme');
    expect(mount(UiAvatar, { props: { name: 'a', online: true } }).find('.ui-avatar__dot').classes()).toContain('s-active');
    expect(mount(UiAvatar, { props: { name: 'a', online: false } }).find('.ui-avatar__dot').classes()).toContain('s-offline');
    expect(mount(UiAvatar, { props: { name: 'a' } }).find('.ui-avatar__dot').exists()).toBe(false);
  });
});

describe('UiBadge', () => {
  it('renders slot text with tone, size and mono classes', () => {
    const w = mount(UiBadge, { props: { tone: 'ok', size: 'sm', mono: true }, slots: { default: 'Online' } });
    expect(w.text()).toBe('Online');
    expect(w.classes()).toEqual(expect.arrayContaining(['ui-badge--ok', 'ui-badge--sm', 't-mono']));
  });

  it('defaults to neutral/xs and renders dot and icon on request', () => {
    const plain = mount(UiBadge, { slots: { default: 'x' } });
    expect(plain.classes()).toEqual(expect.arrayContaining(['ui-badge--neutral', 'ui-badge--xs']));
    expect(plain.find('.ui-badge__dot').exists()).toBe(false);

    const w = mount(UiBadge, { props: { dot: true, icon: 'pi-check' }, slots: { default: 'x' } });
    expect(w.find('.ui-badge__dot').exists()).toBe(true);
    expect(w.find('i.pi.pi-check').exists()).toBe(true);
  });
});

describe('UiStatePanel', () => {
  it('defaults to the empty state with status role and no retry button', () => {
    const w = mount(UiStatePanel);
    expect(w.classes()).toContain('ui-state--empty');
    expect(w.attributes('role')).toBe('status');
    expect(w.find('button').exists()).toBe(false);
    expect(w.find('.ui-state__title').text().length).toBeGreaterThan(0);
  });

  it('loading state shows a spinner icon', () => {
    const w = mount(UiStatePanel, { props: { state: 'loading' } });
    expect(w.classes()).toContain('ui-state--loading');
    expect(w.find('.ui-state__ico i').classes()).toContain('pi-spinner');
  });

  it('error state is an alert with a retry button that emits retry', async () => {
    const w = mount(UiStatePanel, { props: { state: 'error', title: 'Boom', description: 'HTTP 500' } });
    expect(w.classes()).toContain('ui-state--error');
    expect(w.attributes('role')).toBe('alert');
    expect(w.find('.ui-state__title').text()).toBe('Boom');
    expect(w.find('.ui-state__desc').text()).toBe('HTTP 500');
    const retry = w.find('.ui-state__actions button');
    expect(retry.exists()).toBe(true);
    await retry.trigger('click');
    expect(w.emitted('retry')).toHaveLength(1);
  });

  it('custom retryLabel and actions slot override the default retry', () => {
    const labelled = mount(UiStatePanel, { props: { state: 'error', retryLabel: 'Again' } });
    expect(labelled.find('.ui-state__actions button').text()).toContain('Again');

    const custom = mount(UiStatePanel, { props: { state: 'error' }, slots: { actions: '<a id="x">Custom</a>' } });
    expect(custom.find('#x').exists()).toBe(true);
    expect(custom.find('.ui-state__actions button').exists()).toBe(false);
  });
});

describe('UiFactList', () => {
  it('renders label/value pairs and clamps columns to 1..3', () => {
    const items = [{ label: 'ID', value: 'usr_1' }, { label: 'Nothing' }];
    const w = mount(UiFactList, { props: { items, columns: 9 } });
    expect(w.classes()).toContain('ui-facts--cols-3');
    expect(w.findAll('.ui-fact')).toHaveLength(2);
    expect(w.findAll('dt').map((n) => n.text())).toEqual(['ID', 'Nothing']);
    expect(w.findAll('dd')[0].text()).toBe('usr_1');
    expect(w.findAll('dd')[1].text()).toContain('\u2014');
    expect(mount(UiFactList, { props: { items, columns: 0 } }).classes()).toContain('ui-facts--cols-2');
  });

  it('copyable item renders a copy button that copies the raw value', async () => {
    const w = mount(UiFactList, { props: { items: [{ label: 'ID', value: 'usr_1', copyable: true }] } });
    const copy = w.find('.ui-fact__copy');
    expect(copy.exists()).toBe(true);
    expect(copy.attributes('aria-label')).toBeTruthy();
    await copy.trigger('click');
    expect(copyTextMock).toHaveBeenCalledWith('usr_1');
  });

  it('no copy button for empty values or non-copyable items', () => {
    const w = mount(UiFactList, {
      props: { items: [{ label: 'A', value: '', copyable: true }, { label: 'B', value: 'x' }] },
    });
    expect(w.find('.ui-fact__copy').exists()).toBe(false);
  });

  it('href items render a safe external link; linkText buttons emit item-click', async () => {
    const link = { label: 'Page', value: 'p', href: 'https://example.com', linkText: 'Open' };
    const btn = { label: 'World', value: 'w', linkText: 'Show' };
    const w = mount(UiFactList, { props: { items: [link, btn] } });
    const a = w.find('a.ui-fact__link');
    expect(a.attributes('target')).toBe('_blank');
    expect(a.attributes('rel')).toContain('noopener');
    expect(a.text()).toBe('Open');
    await w.find('button.ui-fact__btn-link').trigger('click');
    expect(w.emitted('item-click')).toEqual([[btn]]);
  });
});

describe('UiStatCard', () => {
  it('renders label, value and optional sub text', () => {
    const w = mount(UiStatCard, { props: { label: 'Friends', value: 42, sub: 'online now' } });
    expect(w.find('.ui-stat__label').text()).toBe('Friends');
    expect(w.find('.ui-stat__value').text()).toBe('42');
    expect(w.find('.ui-stat__sub').text()).toBe('online now');
    expect(w.classes()).toContain('ui-stat--neutral');
    expect(w.find('.ui-stat__icon').exists()).toBe(false);
  });

  it('renders zero values, icon and tone class; hides sub when absent', () => {
    const w = mount(UiStatCard, { props: { label: 'Errors', value: 0, tone: 'danger', icon: 'pi-bolt' } });
    expect(w.find('.ui-stat__value').text()).toBe('0');
    expect(w.classes()).toContain('ui-stat--danger');
    expect(w.find('.ui-stat__icon i').classes()).toContain('pi-bolt');
    expect(w.find('.ui-stat__sub').exists()).toBe(false);
  });
});
