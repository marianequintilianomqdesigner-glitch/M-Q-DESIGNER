import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectStandaloneDisplayMode,
  type StandaloneSignals,
} from './pwaRuntime.ts';

const BASE_BROWSER_SIGNALS: StandaloneSignals = {
  displayModeStandalone: false,
  displayModeMinimalUi: false,
  displayModeFullscreen: false,
  displayModeWco: false,
  navigatorStandalone: false,
  referrer: '',
  search: '',
};

describe('src/utils/pwaRuntime', () => {
  it('retorna false em aba comum de navegador', () => {
    assert.equal(detectStandaloneDisplayMode(BASE_BROWSER_SIGNALS), false);
  });

  it('detecta standalone, minimal-ui, fullscreen, window-controls-overlay e iOS navigator.standalone', () => {
    assert.equal(
      detectStandaloneDisplayMode({
        ...BASE_BROWSER_SIGNALS,
        displayModeStandalone: true,
      }),
      true,
    );
    assert.equal(
      detectStandaloneDisplayMode({
        ...BASE_BROWSER_SIGNALS,
        displayModeMinimalUi: true,
      }),
      true,
    );
    assert.equal(
      detectStandaloneDisplayMode({
        ...BASE_BROWSER_SIGNALS,
        displayModeFullscreen: true,
      }),
      true,
    );
    assert.equal(
      detectStandaloneDisplayMode({
        ...BASE_BROWSER_SIGNALS,
        displayModeWco: true,
      }),
      true,
    );
    assert.equal(
      detectStandaloneDisplayMode({
        ...BASE_BROWSER_SIGNALS,
        navigatorStandalone: true,
      }),
      true,
    );
  });

  it('detecta abertura via Android WebAPK referrer e parâmetro ?source=pwa do manifest', () => {
    assert.equal(
      detectStandaloneDisplayMode({
        ...BASE_BROWSER_SIGNALS,
        referrer: 'android-app://com.google.android.apps.chrome',
      }),
      true,
    );
    assert.equal(
      detectStandaloneDisplayMode({
        ...BASE_BROWSER_SIGNALS,
        search: '?source=pwa',
      }),
      true,
    );
    assert.equal(
      detectStandaloneDisplayMode({
        ...BASE_BROWSER_SIGNALS,
        search: '?autostart=1&pwa=1',
      }),
      true,
    );
  });
});
