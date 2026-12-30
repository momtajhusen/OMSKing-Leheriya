process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { als } = require('../src/lib/tenantContext');
const Tenant = require('../src/models/Tenant');
const Product = require('../src/models/Product');
const MasterSku = require('../src/models/MasterSku');
const SkuMapping = require('../src/models/SkuMapping');
const { importChannel } = require('../src/services/catalogMapping.service');
const { imagesBySku, paintOrder } = require('../src/lib/catalogImages');

let memory;
let tenant;

function run(work) {
  return als.run({ tenantId: String(tenant._id), skipTenantFilter: false }, work);
}

test.before(async () => {
  memory = await MongoMemoryServer.create();
  await mongoose.connect(memory.getUri());
  await Promise.all([MasterSku.syncIndexes(), SkuMapping.syncIndexes()]);
  tenant = await Tenant.create({ name: 'Channel photo shop', slug: `photo-${Date.now()}`, kind: 'merchant' });
});

test.after(async () => {
  await mongoose.disconnect();
  if (memory) await memory.stop();
});

test('a Shopify order keeps the SKU photo when Amazon and the saved product photo differ', async () => {
  const title = '3 pc Lucknow Chikankari Hand Embroidery Chiffon Georgette Unstitched Salwar Suit with Georgette Dupatta';
  const skuPhoto = 'https://cdn.shopify.com/s/files/lucknow-chikankari-red.jpg';
  const amazonPhoto = 'https://m.media-amazon.com/images/I/chikankari-amazon.jpg';
  const wrongProductPhoto = 'https://cdn.shopify.com/s/files/pure-modal-silk-bandhej-dupatta.jpg';

  await run(() => importChannel(tenant._id, null, 'shopify', [{
    channelSkuCode: 'LEHLC56',
    channelVariantId: '42309354389597',
    channelProductId: '7579272380509',
    channelTitle: title,
    barcode: '54389597',
    image: skuPhoto,
  }]));
  await run(() => importChannel(tenant._id, null, 'amazon', [{
    channelSkuCode: 'LEHLC56',
    channelVariantId: 'LEHLC56',
    channelProductId: 'B0HS43FLZ9',
    channelTitle: title,
    image: amazonPhoto,
  }]));

  const master = await run(() => MasterSku.findOne({ tenantId: tenant._id, code: 'LEHLC56' }));
  assert.ok(master?.productId);
  await run(() => Product.updateOne({ _id: master.productId }, { $set: { images: [wrongProductPhoto] } }));

  const bySku = await run(() => imagesBySku(tenant._id, ['LEHLC56', title]));
  const painted = paintOrder({
    items: [{ sku: 'LEHLC56', name: title, masterSkuId: String(master._id), imageUrl: '' }],
    subOrders: [{ sku: 'LEHLC56', title, imageUrl: '' }],
    channelLines: [{ sku: 'LEHLC56', imageUrl: '' }],
  }, bySku);

  assert.equal(painted.items[0].imageUrl, skuPhoto);
  assert.equal(painted.subOrders[0].imageUrl, skuPhoto);
  assert.equal(painted.channelLines[0].imageUrl, skuPhoto);
});

test('two designs that share a product title still keep each SKU photo', async () => {
  const title = 'Leheriya Exclusive Premium Quality Kota Doria Block Printed Salwar Suit';
  const pink = 'https://cdn.shopify.com/s/files/kota-kdc-1-pink.jpg';
  const blue = 'https://cdn.shopify.com/s/files/kota-kdc-2-blue.jpg';
  const wrongProductPhoto = 'https://cdn.shopify.com/s/files/premium-handloom-cotton-silk-suit-black.jpg';

  await run(() => importChannel(tenant._id, null, 'shopify', [
    {
      channelSkuCode: 'LEH-KDC-1',
      channelVariantId: '41569338359901',
      channelProductId: '7275209359453',
      channelTitle: title,
      image: pink,
    },
    {
      channelSkuCode: 'LEH-KDC-2',
      channelVariantId: '41569338359902',
      channelProductId: '7275209359454',
      channelTitle: title,
      image: blue,
    },
  ]));
  await run(() => importChannel(tenant._id, null, 'amazon', [{
    channelSkuCode: 'LEH-KDC-1',
    channelVariantId: 'LEH-KDC-1',
    channelProductId: 'B0HQCYMHBH',
    channelTitle: title,
    image: 'https://m.media-amazon.com/images/I/kota-amazon.jpg',
  }]));

  const master = await run(() => MasterSku.findOne({ tenantId: tenant._id, code: 'LEH-KDC-1' }));
  await run(() => Product.updateOne({ _id: master.productId }, { $set: { images: [wrongProductPhoto] } }));

  const bySku = await run(() => imagesBySku(tenant._id, ['LEH-KDC-1', 'LEH-KDC-2', title]));
  const painted = paintOrder({
    items: [
      { sku: 'LEH-KDC-1', name: title, imageUrl: '' },
      { sku: 'LEH-KDC-2', name: title, imageUrl: '' },
    ],
    subOrders: [],
    channelLines: [],
  }, bySku);

  assert.equal(painted.items[0].imageUrl, pink);
  assert.equal(painted.items[1].imageUrl, blue);
});
