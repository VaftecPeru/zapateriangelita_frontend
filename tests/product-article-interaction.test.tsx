import assert from 'node:assert/strict';
import React, { act } from 'react';
import { Simulate } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import ProductEditorModal from '../src/pages/admin/product/ProductEditorModal';
import { productService } from '../src/services/crudService';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
});
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  File: dom.window.File,
  FormData: dom.window.FormData,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const product = {
  id: 1, product_code: '2001', name: 'Zapatilla Casual Dama', model: 'GENERAL-2001',
  category_id: 1, category: {id: 1, name: 'Zapatillas'}, brand_id: 2,
  brand: {id: 2, name: 'Angelita'}, price: 129.9, stock: 14,
  size: '38,39', color: 'Negro,Beige', material: 'Cuero', description: '',
  gender: 'mujer' as const, barcode: '7501234567890', collection_name: 'Primavera',
  seo_title: 'Zapatilla Casual Angelita', seo_description: 'Cómoda y elegante',
  img: '', rating: 0, reviews: 0, status: 'normal' as const,
  images: ['/uploads/products/portada.webp'],
  color_images: {Negro: ['/uploads/products/negro.webp'], Beige: ['/uploads/products/beige.webp']},
  color_sizes: {Negro: ['38', '39'], Beige: ['38', '39']},
  colors: [{color: 'Negro', hex: '#111111', price: 149.90}, {color: 'Beige', hex: '#d6c2a1', price: null}],
  variant_stocks: [
    {id: 1,color: 'Negro',size: '38',stock: 2,article_model: '2001-N',sku: '2001-N-38'},
    {id: 2,color: 'Negro',size: '39',stock: 3,article_model: '2001-N',sku: '2001-N-39'},
    {id: 3,color: 'Beige',size: '38',stock: 4,article_model: '2001-B',sku: '2001-B-38'},
    {id: 4,color: 'Beige',size: '39',stock: 5,article_model: '2001-B',sku: '2001-B-39'},
  ],
};
const mount = dom.window.document.getElementById('root')!;
const root = createRoot(mount);
let captured: FormData | null = null;
const original = productService.update;
(productService as any).update = async (_id: number, form: FormData) => {
  captured = form;
  return { data: product };
};
let saved = 0;
const createObjectURL = URL.createObjectURL;
const revokeObjectURL = URL.revokeObjectURL;

async function addPhoto(label: string, filename: string) {
  const input = mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  assert.ok(input);
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new dom.window.File(['photo'], filename, { type: 'image/webp' })],
  });
  await act(async () => input.dispatchEvent(new dom.window.Event('change', { bubbles: true })));
}

async function run() {
  try {
    URL.createObjectURL = () => 'blob:' + Math.random();
    URL.revokeObjectURL = () => {};
    await act(async () => root.render(React.createElement(ProductEditorModal, {
      open: true,
      product: product as any,
      products: [product as any],
      categories: [{id: 1,name: 'Zapatillas'}],
      subcategories: [], brands: [{id: 2,name: 'Angelita'}],
      onClose: () => undefined, onSaved: () => {saved++;},
    })));
    assert.equal(mount.querySelector<HTMLInputElement>('input[aria-label="Código de barras"]')?.value, '7501234567890');
    assert.equal(mount.querySelector<HTMLInputElement>('input[aria-label="Título SEO"]')?.value, 'Zapatilla Casual Angelita');
    assert.equal(mount.querySelector<HTMLTextAreaElement>('textarea[aria-label="Descripción SEO"]')?.value, 'Cómoda y elegante');
    assert.equal(mount.querySelector<HTMLInputElement>('input[name="product_gender"]:checked')?.value, 'mujer');
    const collectionButton = [...mount.querySelectorAll('button')].find(button => button.textContent === 'Colección');
    assert.ok(collectionButton);
    await act(async () => collectionButton!.dispatchEvent(new dom.window.MouseEvent('click', {bubbles:true})));
    assert.equal(mount.querySelector<HTMLInputElement>('input[aria-label="Colección del producto"]')?.value, 'Primavera');
    const modelN = mount.querySelector<HTMLInputElement>('input[aria-label="Modelo para color Negro"]');
    const modelB = mount.querySelector<HTMLInputElement>('input[aria-label="Modelo para color Beige"]');
    assert.equal(modelN?.value, '2001-N');
    assert.equal(modelB?.value, '2001-B');
    const negroPrice = mount.querySelector<HTMLInputElement>('input[aria-label="Precio variante Negro"]');
    const beigePrice = mount.querySelector<HTMLInputElement>('input[aria-label="Precio variante Beige"]');
    assert.equal(negroPrice?.disabled, false, 'El precio del color debe ser editable');
    assert.equal(negroPrice?.value, '149.9', 'Debe recuperar el precio personalizado persistido');
    assert.equal(beigePrice?.value, '129.9', 'El color anterior parte del precio general vigente');
    const generalPrice = [...mount.querySelectorAll('label')]
      .find(label => label.textContent?.includes('Precio de venta (MXN)'))?.querySelector('input');
    assert.ok(generalPrice);
    await act(async () => {
      generalPrice.value = '199.90';
      Simulate.change(generalPrice);
    });
    assert.equal(negroPrice?.value, '149.9');
    assert.equal(beigePrice?.value, '129.9', 'Cambiar el precio general no modifica un color existente');
    const toggles = Array.from(mount.querySelectorAll('button')).filter(b => b.textContent?.includes('SKU por talla'));
    assert.equal(toggles.length, 2);
    await act(async () => toggles[0].dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true})));
    assert.equal(mount.querySelector<HTMLInputElement>('input[aria-label="SKU color Negro talla 38"]')?.value, '2001-N-38');
    await act(async () => toggles[1].dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true})));
    assert.equal(mount.querySelector<HTMLInputElement>('input[aria-label="SKU color Beige talla 39"]')?.value, '2001-B-39');
    assert.ok(mount.querySelector('.product-editor-workspace'), 'Debe mostrar vista de trabajo amplia');
    assert.ok(mount.querySelector('aside[aria-label="Opciones y resumen del producto"]'), 'Falta panel lateral de precios e inventario');
    assert.equal(mount.querySelector<HTMLInputElement>('input[aria-label="Código general del producto"]')?.value, '2001');
    assert.ok(mount.textContent?.includes('Inventario general'));
    const firstRow = mount.querySelector('tbody tr');
    assert.equal(firstRow?.querySelector('output')?.textContent, '5');
    const rows = mount.querySelectorAll('tbody tr');
    assert.ok(rows.length >= 2);
    const previewButton = [...mount.querySelectorAll('button')].find((button) => button.textContent?.includes('Vista previa'));
    assert.ok(previewButton, 'Falta acción de vista previa');
    await act(async () => previewButton!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
    assert.ok(mount.querySelector('[role="dialog"][aria-label="Vista previa del producto"]'), 'Vista previa no se abrió');
    const closePreview = mount.querySelector<HTMLButtonElement>('button[aria-label="Cerrar vista previa"]');
    await act(async () => closePreview!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
    assert.equal(mount.querySelector('[role="dialog"]'), null);

    await addPhoto('Agregar fotos generales', 'lateral.webp');
    await addPhoto('Agregar fotos generales', 'suela.webp');
    await addPhoto('Agregar fotos de Negro', 'negro-lateral.webp');
    await addPhoto('Agregar fotos de Beige', 'beige-lateral.webp');
    assert.match(mount.querySelector('img[alt="Portada"]')?.getAttribute('src') ?? '', /portada\.webp$/);

    const draftButton = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Guardar borrador'));
    assert.ok(draftButton, 'Debe existir acción de borrador con precio positivo');
    assert.equal(draftButton?.disabled, false);
    await act(async () => {
      draftButton!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
      // jsdom no activa implícitamente el envío de un form con click simulado.
      mount.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    });
    assert.ok(captured, 'Formulario no envió cambios a la API simulada');
    assert.deepEqual(JSON.parse(String(captured!.get('image_slots'))), [
      '/uploads/products/portada.webp', '__NEW__', '__NEW__',
    ]);
    assert.deepEqual(captured!.getAll('new_images[]').map((file) => (file as File).name), ['lateral.webp', 'suela.webp']);
    assert.deepEqual(JSON.parse(String(captured!.get('color_image_slots'))), [
      ['/uploads/products/negro.webp', '__NEW__'],
      ['/uploads/products/beige.webp', '__NEW__'],
    ]);
    assert.equal((captured!.get('color_images[0][]') as File).name, 'negro-lateral.webp');
    assert.equal((captured!.get('color_images[1][]') as File).name, 'beige-lateral.webp');
    const payload = JSON.parse(String(captured!.get('variant_stocks')));
    assert.equal(payload.length, 4);
    assert.equal(payload[0].article_model, '2001-N');
    assert.equal(payload[2].article_model, '2001-B');
    assert.equal(payload[3].sku, '2001-B-39');
    assert.equal(captured!.get('stock'), '14');
    assert.equal(captured!.get('price'), '199.9');
    assert.deepEqual(JSON.parse(String(captured!.get('color_prices'))), {Negro: 149.9, Beige: 129.9},
      'Se guardan los dos importes como precios independientes');
    assert.equal(captured!.get('gender'), 'mujer');
    assert.equal(captured!.get('barcode'), '7501234567890');
    assert.equal(captured!.get('collection_name'), 'Primavera');
    assert.equal(captured!.get('seo_title'), 'Zapatilla Casual Angelita');
    assert.equal(captured!.get('seo_description'), 'Cómoda y elegante');
    assert.equal(captured!.get('is_active'), '0', 'Guardar borrador debe desactivar la publicación incluso con precio');

    assert.equal(saved, 1);
    console.log('PASS Formulario interactivo: carga, SKU, modelos por color y payload de edición conciliados.');
  } finally {
    (productService as any).update = original;
    await act(async () => root.unmount());
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    dom.window.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
