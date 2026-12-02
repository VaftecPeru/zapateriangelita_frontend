import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from '../src/hooks/useAuth';
import { CartProvider } from '../src/hooks/useCart';
import { authService } from '../src/services/authService';
import apiClient from '../src/services/apiClient';
import { userService } from '../src/services/crudService';
import axios from 'axios';
import LoginPage, { getLoginErrorMessage } from '../src/pages/LoginPage';
import CheckoutPageV2 from '../src/pages/CheckoutPageV2';
import { authDestination } from '../src/utils/authDestination';

const dom = new JSDOM('<div id="root"></div>', { url: 'https://test.invalid/' });
// Ninguna prueba puede alcanzar la API real, incluso si falta un mock.
const denyNetwork = async () => { throw new Error('Unexpected network request in offline UI test'); };
axios.defaults.adapter = denyNetwork;
apiClient.defaults.adapter = denyNetwork;
for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
  navigator: dom.window.navigator, localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage })) {
  Object.defineProperty(globalThis, key, { value, configurable: true });
}
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};
globalThis.fetch = async () => ({ ok: true, json: async () => [] } as Response);
const customer = { id: 17, email: 'customer@gmail.com', name: 'Cliente', role: 'user' };
let auth: ReturnType<typeof useAuth>;
let root: Root | undefined;
let googleCallback: ((response: { credential: string }) => void) | undefined;
window.google = { accounts: { id: {
  initialize: options => { googleCallback = options.callback; }, renderButton: () => {},
} } };
authService.googleConfig = async () => ({ data: { enabled: true, client_id: 'test-client' } } as any);
authService.googleWelcome = () => new Promise(() => {}); // SMTP nunca responde: no debe bloquear el panel.

function Probe() {
  auth = useAuth();
  const location = useLocation();
  return <div id="session" data-path={location.pathname} data-auth={String(auth.isAuthenticated)}>
    {auth.loading ? 'loading' : auth.sessionError || auth.user?.email || 'guest'}
  </div>;
}
async function mount(element: React.ReactNode, token?: string) {
  if (root) await act(async () => root!.unmount());
  localStorage.clear(); sessionStorage.clear();
  if (token) localStorage.setItem('token', token);
  root = createRoot(document.getElementById('root')!);
  await act(async () => { root!.render(element); });
}
const provider = () => <MemoryRouter><AuthProvider><Probe /></AuthProvider></MemoryRouter>;
function check(name: string, assertion: () => void) { assertion(); console.log(`PASS ${name}`); }

async function run() {
  check('Login: errores de red, timeout y servidor usan mensajes comprensibles', () => {
    assert.equal(
      getLoginErrorMessage({ code: 'ERR_NETWORK', message: 'Network Error' }),
      'No fue posible conectar con el servidor. Comprueba tu conexión e intenta nuevamente.',
    );
    assert.equal(
      getLoginErrorMessage({ code: 'ECONNABORTED', message: 'timeout of 10000ms exceeded' }),
      'La conexión con el servidor tardó demasiado. Intenta nuevamente.',
    );
    assert.equal(
      getLoginErrorMessage({ response: { status: 503, data: { message: 'SQLSTATE secret' } } }),
      'El servicio no está disponible temporalmente. Intenta nuevamente más tarde.',
    );
    assert.equal(
      getLoginErrorMessage({ response: { status: 401, data: { message: 'Credenciales incorrectas.' } } }),
      'Credenciales incorrectas.',
    );
    assert.equal(
      getLoginErrorMessage(new Error('Google no devolvió una sesión válida.')),
      'Google no devolvió una sesión válida.',
    );
  });

  const originalPost = (apiClient as any).post;
  let passwordRequest: { url?: string; data?: any } = {};
  (apiClient as any).post = async (url: string, data: any) => {
    passwordRequest = { url, data };
    return { data: { success: true, user: customer } };
  };
  await userService.changePassword('Actual123!', 'NuevaClave123!', 'NuevaClave123!');
  check('Cambio de contraseña envía contraseña actual y confirmación al backend', () => {
    assert.equal(passwordRequest.url, '/user/change-password');
    assert.deepEqual(passwordRequest.data, {
      current_password: 'Actual123!',
      password: 'NuevaClave123!',
      password_confirmation: 'NuevaClave123!',
    });
  });
  (apiClient as any).post = originalPost;

  check('Contraseña temporal prioriza la ruta obligatoria', () => {
    assert.equal(authDestination('user', '/welcome', true), '/change-temporary-password');
    assert.equal(authDestination('admin', '/admin/dashboard', true), '/change-temporary-password');
    assert.equal(authDestination('superadmin', undefined, true), '/change-temporary-password');
  });

  authService.getProfile = async () => { throw { response: { status: 503 } }; };
  await mount(provider(), 'persisted-token');
  check('Fallo temporal conserva token y no autoriza con datos locales', () => {
    assert.equal(localStorage.getItem('token'), 'persisted-token');
    assert.equal(auth.isAuthenticated, false); assert.ok(auth.sessionError);
  });
  authService.getProfile = async () => ({ data: customer } as any);
  await act(async () => { await auth.retrySession(); });
  check('Reintento recupera sesión aunque falte el perfil local', () => {
    assert.equal(auth.user?.id, 17); assert.equal(auth.sessionError, null);
  });
  authService.getProfile = async () => { throw { response: { status: 401 } }; };
  await mount(provider(), 'expired-token');
  check('Sesión realmente rechazada elimina el token', () => {
    assert.equal(localStorage.getItem('token'), null); assert.equal(auth.isAuthenticated, false);
  });
  let rejectOld: (error: unknown) => void = () => {};
  authService.getProfile = () => new Promise((_resolve, reject) => { rejectOld = reject; });
  await mount(provider(), 'old-token');
  await act(async () => { auth.login(customer, 'new-token'); rejectOld({ response: { status: 401 } }); });
  check('Respuesta antigua no borra una sesión recién emitida', () => {
    assert.equal(localStorage.getItem('token'), 'new-token'); assert.equal(auth.user?.id, 17);
  });

  // Favorites must use the authenticated API, not browser-global storage.
  const savedGet = apiClient.get;
  const savedPost = apiClient.post;
  let favoritePosts = 0;
  const product = { id: 42, name: 'Zapato', price: 199 };
  let active = false;
  (apiClient as any).get = async (url: string) => {
    assert.equal(url, '/favorites');
    return { data: active ? [{ product_id: 42, product }] : [] };
  };
  (apiClient as any).post = async (url: string, payload: any) => {
    assert.equal(url, '/favorites');
    assert.deepEqual(payload, { product_id: 42 });
    favoritePosts++;
    active = !active;
    return { data: { active } };
  };
  authService.getProfile = async () => ({ data: customer } as any);
  await mount(provider(), 'favorite-token');
  await act(async () => { await Promise.all([auth.toggleFavorite(product), auth.toggleFavorite(product)]); });
  check('Favorito persistido y doble clic bloqueado', () => {
    assert.equal(favoritePosts, 1);
    assert.deepEqual(auth.favorites.map(f => f.id), [42]);
    assert.equal(localStorage.getItem('favorites'), null);
  });
  await mount(provider(), 'favorite-token');
  check('Recarga obtiene favoritos del servidor', () => assert.equal(auth.favorites[0]?.id, 42));
  await act(async () => { await auth.toggleFavorite(product); });
  check('Quitar favorito confirma estado del servidor', () => assert.equal(auth.favorites.length, 0));
  (apiClient as any).post = async () => { throw new Error('offline'); };
  await act(async () => { await auth.toggleFavorite(product); });
  check('Fallo de red no inventa favoritos', () => {
    assert.equal(auth.favorites.length, 0);
    assert.ok(auth.favoriteError);
  });
  await act(async () => { auth.retryFavorites(); });
  check('Reintento recupera lista del servidor', () => assert.equal(auth.favoriteError, null));
  (apiClient as any).get = savedGet;
  (apiClient as any).post = savedPost;

  let loginCalls = 0;
  let resolveLogin: ((value: any) => void) | undefined;
  authService.login = () => {
    loginCalls++;
    return new Promise(resolve => { resolveLogin = resolve; }) as any;
  };

  await mount(<MemoryRouter initialEntries={['/login']}>
    <AuthProvider><Routes><Route path="/login" element={<LoginPage />} />
      <Route path="*" element={<Probe />} /></Routes></AuthProvider>
  </MemoryRouter>);

  const loginForm = document.querySelector('form.login-form') as HTMLFormElement;
  assert.ok(loginForm);
  await act(async () => {
    loginForm.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    loginForm.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
  check('Doble submit de login genera una sola petición', () => {
    assert.equal(loginCalls, 1);
  });

  await act(async () => {
    resolveLogin?.({ data: { user: customer, token: 'login-token' } });
    await Promise.resolve();
  });

  authService.login = async () => {
    throw {
      response: {
        status: 429,
        data: { retry_after: 46 },
        headers: { 'retry-after': '10' },
      },
    };
  };

  await mount(<MemoryRouter initialEntries={['/login']}>
    <AuthProvider><Routes><Route path="/login" element={<LoginPage />} />
      <Route path="*" element={<Probe />} /></Routes></AuthProvider>
  </MemoryRouter>);

  const throttledForm = document.querySelector('form.login-form') as HTMLFormElement;
  await act(async () => {
    throttledForm.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
  check('Login respeta retry_after del backend sobre el fallback local', () => {
    assert.match(document.querySelector('[role="alert"]')?.textContent || '', /46 segundos/);
    assert.match(document.querySelector('.btn-submit')?.textContent || '', /Espera 46s/);
  });

  for (const from of ['/profile/purchases', '/checkout', undefined]) {
    let calls = 0;
    authService.googleLogin = async () => { calls++; return { data: { user: customer, token: 'google-token', account_created: true } } as any; };
    await mount(<MemoryRouter initialEntries={[{ pathname: '/login', state: { from } }]}>
      <AuthProvider><Routes><Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Probe />} /></Routes></AuthProvider>
    </MemoryRouter>);
    assert.ok(googleCallback);
    await act(async () => { await Promise.all([googleCallback!({ credential: 'signed-token' }), googleCallback!({ credential: 'signed-token' })]); });
    check(`Google conserva destino ${from || '/welcome'} sin esperar SMTP`, () => {
      assert.equal(document.getElementById('session')?.dataset.path, from || '/welcome');
      assert.equal(document.getElementById('session')?.dataset.auth, 'true');
      assert.equal(calls, 1); assert.equal(localStorage.getItem('token'), 'google-token');
    });
  }

  let verifyCalls = 0;
  (apiClient as any).get = async (url: string) => {
    if (url === '/checkout/payments/openpay/verify') {
      verifyCalls++;
      return { data: { payment_status: 'paid', order_id: 55, auth_token: 'checkout-token', user: customer } };
    }
    return { data: url === '/addresses' ? [] : { price: 0 } };
  };
  // La sesión de checkout existe antes de montar el retorno de 3DS.
  function CheckoutFixture() {
    sessionStorage.setItem('angelita_checkout_token_order_55', 'proof');
    sessionStorage.setItem('angelita_checkout_order_id', '55');
    return <CheckoutPageV2 />;
  }
  await mount(<MemoryRouter initialEntries={['/checkout?openpay_return=1&order_id=55&id=transaction-55']}>
    <AuthProvider><CartProvider><Routes><Route path="/checkout" element={<CheckoutFixture />} />
      <Route path="/profile/purchases" element={<Probe />} /></Routes></CartProvider></AuthProvider>
  </MemoryRouter>);
  check('Pago confirmado abre Mis compras autenticado sin recargar', () => {
    assert.equal(document.getElementById('session')?.dataset.path, '/profile/purchases');
    assert.equal(auth.user?.id, 17); assert.equal(localStorage.getItem('token'), 'checkout-token');
    assert.equal(verifyCalls, 1);
  });
  await act(async () => root!.unmount());
}
run().catch(error => { console.error(error); process.exitCode = 1; });
