const test = require('node:test');
const assert = require('node:assert/strict');
const { createMockElement, createSandbox, loadScripts } = require('./helpers/loadScript');

function setupMotorbike() {
  const elements = {
    bikeMaintenanceForm: createMockElement('bikeMaintenanceForm'),
    maintBikeName: createMockElement('maintBikeName', { value: 'NMAX' }),
    maintTitleSelect: createMockElement('maintTitleSelect', { value: 'Lọc bụi nồi' }),
    maintCustomTitleRow: createMockElement('maintCustomTitleRow', { classes: ['hidden'] }),
    maintCustomTitle: createMockElement('maintCustomTitle'),
    maintOdo: createMockElement('maintOdo', { value: '15000' }),
    maintCost: createMockElement('maintCost', { value: '120000' }),
    maintDate: createMockElement('maintDate', { value: '2026-11-24' }),
    bikeMaintenanceList: createMockElement('bikeMaintenanceList'),
    partsModalTitle: createMockElement('partsModalTitle'),
    partsModalOdo: createMockElement('partsModalOdo'),
    partsModalList: createMockElement('partsModalList')
  };

  const ctx = createSandbox({ elements });
  loadScripts(ctx, ['js/config.js', 'js/utils.js', 'js/modules/motorbike.js']);

  const app = {
    data: {
      settings: { nmaxOdo: 14850, grandeOdo: 8200 },
      bikeMaintenances: [],
      expenses: []
    },
    save() {},
    render() {},
    renderCategoryList() {},
    log: { system() {} }
  };
  ctx.app = app;
  const moto = new ctx.MotorbikeModule(app);
  app.motorbike = moto;
  return { ctx, app, moto, elements };
}

test('getPartsCatalog includes Lọc bụi nồi and does not collide with belt_roller keywords', () => {
  const { moto } = setupMotorbike();
  const catalog = moto.getPartsCatalog();
  const dustFilter = catalog.find(p => p.id === 'cvt_dust_filter');
  const beltRoller = catalog.find(p => p.id === 'belt_roller');

  assert.ok(dustFilter, 'cvt_dust_filter should exist in catalog');
  assert.equal(dustFilter.name, 'Lọc bụi nồi (CVT Dust Filter)');
  assert.ok(dustFilter.keywords.some(k => 'lọc bụi nồi'.includes(k)));
  assert.equal(beltRoller.keywords.some(k => 'lọc bụi nồi'.includes(k)), false);
});

test('saveBikeMaintenance saves Lọc bụi nồi and updates bike ODO', () => {
  const { app, moto, elements } = setupMotorbike();
  elements.maintBikeName.value = 'NMAX';
  elements.maintTitleSelect.value = 'Lọc bụi nồi';
  elements.maintOdo.value = '15500';
  elements.maintCost.value = '120000';
  elements.maintDate.value = '2026-11-24';

  moto.saveBikeMaintenance();
  assert.equal(app.data.bikeMaintenances.length, 1);
  assert.equal(app.data.bikeMaintenances[0].title, 'Lọc bụi nồi');
  assert.equal(app.data.settings.nmaxOdo, 15500);
});

test('saveBikeMaintenance allows empty cost (defaults to 0)', () => {
  const { ctx, app, moto, elements } = setupMotorbike();
  elements.maintBikeName.value = 'Grande';
  elements.maintTitleSelect.value = 'Lọc bụi nồi';
  elements.maintOdo.value = '9000';
  elements.maintCost.value = '';
  elements.maintDate.value = '2026-11-24';

  moto.saveBikeMaintenance();
  assert.equal(ctx._alerts.length, 0);
  assert.equal(app.data.bikeMaintenances.length, 1);
  assert.equal(app.data.bikeMaintenances[0].cost, 0);
});

test('saveBikeMaintenance parses dot-formatted ODO and cost values', () => {
  const { ctx, app, moto, elements } = setupMotorbike();
  elements.maintBikeName.value = 'NMAX';
  elements.maintTitleSelect.value = 'Thay nhớt máy';
  elements.maintOdo.value = '16.500';
  elements.maintCost.value = '350.000';
  elements.maintDate.value = '2026-11-24';

  moto.saveBikeMaintenance();
  assert.equal(ctx._alerts.length, 0);
  assert.equal(app.data.bikeMaintenances[0].odo, 16500);
  assert.equal(app.data.bikeMaintenances[0].cost, 350000);
  assert.equal(app.data.settings.nmaxOdo, 16500);
});

test('renderMaintenanceList sorts newest date first and filters by NMAX / Grande', () => {
  const { app, moto, elements } = setupMotorbike();
  app.data.bikeMaintenances = [
    { id: '1', bike: 'NMAX', title: 'Cũ nhất', odo: 10000, cost: 200000, date: '2026-01-10T12:00:00.000Z' },
    { id: '2', bike: 'Grande', title: 'Mới nhất', odo: 8500, cost: 0, date: '2026-11-24T12:00:00.000Z' },
    { id: '3', bike: 'NMAX', title: 'Giữa', odo: 12000, cost: 150000, date: '2026-06-15T12:00:00.000Z' }
  ];

  moto.renderMaintenanceList();
  const htmlAll = elements.bikeMaintenanceList.innerHTML;
  assert.ok(htmlAll.indexOf('Mới nhất') < htmlAll.indexOf('Giữa'));
  assert.ok(htmlAll.indexOf('Giữa') < htmlAll.indexOf('Cũ nhất'));

  moto.filterMaintenanceBike('NMAX');
  const htmlNmax = elements.bikeMaintenanceList.innerHTML;
  assert.ok(htmlNmax.includes('Giữa'));
  assert.ok(htmlNmax.includes('Cũ nhất'));
  assert.equal(htmlNmax.includes('Mới nhất'), false);

  moto.filterMaintenanceBike('Grande');
  const htmlGrande = elements.bikeMaintenanceList.innerHTML;
  assert.ok(htmlGrande.includes('Mới nhất'));
  assert.equal(htmlGrande.includes('Giữa'), false);
});

test('syncWearTodos auto-adds high-priority todo at >=90% wear (NMAX->Đ, Grande->S) without duplicates', () => {
  const { app, moto } = setupMotorbike();
  app.data.todos = [];
  // NMAX ODO = 14850; engine_oil interval = 2500 -> last change at 12500 => kmUsed = 2350 (94% >= 90%)
  // Grande ODO = 8200; engine_oil interval = 2500 -> last change at 5900 => kmUsed = 2300 (92% >= 90%)
  app.data.settings = { nmaxOdo: 14850, grandeOdo: 8200 };
  app.data.bikeMaintenances = [
    { id: 'm1', bike: 'NMAX', title: 'Thay nhớt máy', odo: 12500, cost: 0, date: '2026-10-01T12:00:00.000Z' },
    { id: 'm2', bike: 'Grande', title: 'Thay nhớt máy', odo: 5900, cost: 0, date: '2026-10-01T12:00:00.000Z' }
  ];

  const added1 = moto.syncWearTodos(['NMAX', 'Grande']);
  assert.ok(added1 >= 2);

  const nmaxOilTodo = app.data.todos.find(t => t.autoPartKey === 'NMAX:engine_oil');
  const grandeOilTodo = app.data.todos.find(t => t.autoPartKey === 'Grande:engine_oil');
  assert.ok(nmaxOilTodo, 'NMAX engine oil todo should be created');
  assert.equal(nmaxOilTodo.priority, 'high');
  assert.equal(nmaxOilTodo.user, 'Đ');
  assert.equal(nmaxOilTodo.category, 'Xe Máy');

  assert.ok(grandeOilTodo, 'Grande engine oil todo should be created');
  assert.equal(grandeOilTodo.priority, 'high');
  assert.equal(grandeOilTodo.user, 'S');

  // Calling again should not create duplicates
  const added2 = moto.syncWearTodos(['NMAX', 'Grande']);
  assert.equal(added2, 0);

  // Logging a fresh oil change for NMAX should automatically mark NMAX:engine_oil todo as done
  app.data.bikeMaintenances.push({
    id: 'm3',
    bike: 'NMAX',
    title: 'Thay nhớt máy',
    odo: 14850,
    cost: 250000,
    date: '2026-11-25T12:00:00.000Z'
  });
  moto.syncWearTodos(['NMAX']);
  assert.equal(nmaxOilTodo.done, true, 'NMAX engine oil todo should auto-complete after maintenance');
  assert.equal(grandeOilTodo.done, false, 'Grande engine oil todo should remain incomplete');
});

test('saveBikeInfo and loadBikeInfoToForm persist plate, chassis, and ODO in settings', () => {
  const { app, moto, elements } = setupMotorbike();
  app.data.settings = {
    nmaxOdo: 14850,
    grandeOdo: 8200,
    nmaxPlate: 'TEST-01',
    nmaxChassis: 'VIN-01',
    grandePlate: '',
    grandeChassis: ''
  };
  for (const id of ['bikeNmaxPlate', 'bikeNmaxChassis', 'bikeNmaxOdo', 'bikeGrandePlate', 'bikeGrandeChassis', 'bikeGrandeOdo']) {
    elements[id] = createMockElement(id);
  }

  moto.loadBikeInfoToForm();
  assert.equal(elements.bikeNmaxPlate.value, 'TEST-01');
  assert.equal(elements.bikeNmaxChassis.value, 'VIN-01');
  assert.equal(elements.bikeGrandePlate.value, '');

  elements.bikeNmaxPlate.value = ' 59A1-123.45 ';
  elements.bikeNmaxChassis.value = ' CHASSIS-NMAX ';
  elements.bikeNmaxOdo.value = '15.000';
  elements.bikeGrandePlate.value = ' 59B2-678.90 ';
  elements.bikeGrandeChassis.value = ' CHASSIS-GRANDE ';
  elements.bikeGrandeOdo.value = '8.500';

  moto.saveBikeInfo();
  assert.equal(app.data.settings.nmaxPlate, '59A1-123.45');
  assert.equal(app.data.settings.nmaxChassis, 'CHASSIS-NMAX');
  assert.equal(app.data.settings.nmaxOdo, 15000);
  assert.equal(app.data.settings.grandePlate, '59B2-678.90');
  assert.equal(app.data.settings.grandeChassis, 'CHASSIS-GRANDE');
  assert.equal(app.data.settings.grandeOdo, 8500);
});

test('getPartsCatalog splits brake pads into front and rear and tracks them independently', () => {
  const { app, moto, elements } = setupMotorbike();
  const catalog = moto.getPartsCatalog();
  const front = catalog.find(p => p.id === 'brake_pads_front');
  const rear = catalog.find(p => p.id === 'brake_pads_rear');

  assert.ok(front, 'brake_pads_front should exist in catalog');
  assert.ok(rear, 'brake_pads_rear should exist in catalog');
  assert.equal(catalog.find(p => p.id === 'brake_pads'), undefined);

  // Front only + rear tire in same entry should not match rear brake pad
  app.data.settings = { nmaxOdo: 16000, grandeOdo: 8200 };
  app.data.bikeMaintenances = [
    { id: 'bf1', bike: 'NMAX', title: 'Thay má phanh trước, Thay lốp sau', odo: 15000, cost: 200000, date: '2026-11-20T12:00:00.000Z' },
    { id: 'br1', bike: 'NMAX', title: 'Thay má phanh sau', odo: 10000, cost: 180000, date: '2026-06-10T12:00:00.000Z' }
  ];

  const statuses = moto.getPartsStatus('NMAX');
  const frontStatus = statuses.find(s => s.part.id === 'brake_pads_front');
  const rearStatus = statuses.find(s => s.part.id === 'brake_pads_rear');

  assert.equal(frontStatus.lastOdo, 15000);
  assert.equal(frontStatus.kmUsed, 1000);
  assert.equal(rearStatus.lastOdo, 10000);
  assert.equal(rearStatus.kmUsed, 6000);

  moto.currentPartsBike = 'NMAX';
  moto.renderPartsStatusContent();
  const modalHtml = elements.partsModalList.innerHTML;
  assert.ok(modalHtml.includes('Má phanh trước (Front Brake Pads)'));
  assert.ok(modalHtml.includes('Má phanh sau (Rear Brake Pads)'));
  assert.ok(modalHtml.includes('15.000 km'));
  assert.ok(modalHtml.includes('10.000 km'));
});

test('brake pad matching preserves backward compatibility with legacy generic records', () => {
  const { app, moto } = setupMotorbike();
  app.data.settings = { nmaxOdo: 15000, grandeOdo: 9000 };
  app.data.bikeMaintenances = [
    { id: 'leg1', bike: 'Grande', title: 'Thay má phanh / Bố thắng', odo: 8000, cost: 150000, date: '2026-10-01T12:00:00.000Z' },
    { id: 'both1', bike: 'NMAX', title: 'Thay má phanh trước & sau', odo: 14000, cost: 350000, date: '2026-11-01T12:00:00.000Z' }
  ];

  const grandeStatuses = moto.getPartsStatus('Grande');
  assert.equal(grandeStatuses.find(s => s.part.id === 'brake_pads_front').lastOdo, 8000);
  assert.equal(grandeStatuses.find(s => s.part.id === 'brake_pads_rear').lastOdo, 8000);

  const nmaxStatuses = moto.getPartsStatus('NMAX');
  assert.equal(nmaxStatuses.find(s => s.part.id === 'brake_pads_front').lastOdo, 14000);
  assert.equal(nmaxStatuses.find(s => s.part.id === 'brake_pads_rear').lastOdo, 14000);
});

test('getPartsCatalog splits tires into front and rear and tracks them independently', () => {
  const { app, moto, elements } = setupMotorbike();
  const catalog = moto.getPartsCatalog();
  const front = catalog.find(p => p.id === 'tires_front');
  const rear = catalog.find(p => p.id === 'tires_rear');

  assert.ok(front, 'tires_front should exist in catalog');
  assert.ok(rear, 'tires_rear should exist in catalog');
  assert.equal(catalog.find(p => p.id === 'tires'), undefined);

  app.data.settings = { nmaxOdo: 18000, grandeOdo: 12000 };
  app.data.bikeMaintenances = [
    { id: 'tf1', bike: 'NMAX', title: 'Thay lốp xe trước, Thay má phanh sau', odo: 17000, cost: 650000, date: '2026-11-20T12:00:00.000Z' },
    { id: 'tr1', bike: 'NMAX', title: 'Thay lốp xe sau', odo: 12000, cost: 850000, date: '2026-06-10T12:00:00.000Z' },
    { id: 'tl1', bike: 'Grande', title: 'Thay lốp xe', odo: 10000, cost: 1100000, date: '2026-09-01T12:00:00.000Z' }
  ];

  const nmaxStatuses = moto.getPartsStatus('NMAX');
  assert.equal(nmaxStatuses.find(s => s.part.id === 'tires_front').lastOdo, 17000);
  assert.equal(nmaxStatuses.find(s => s.part.id === 'tires_rear').lastOdo, 12000);

  // Backward compatibility with legacy generic "Thay lốp xe"
  const grandeStatuses = moto.getPartsStatus('Grande');
  assert.equal(grandeStatuses.find(s => s.part.id === 'tires_front').lastOdo, 10000);
  assert.equal(grandeStatuses.find(s => s.part.id === 'tires_rear').lastOdo, 10000);

  moto.currentPartsBike = 'NMAX';
  moto.renderPartsStatusContent();
  const modalHtml = elements.partsModalList.innerHTML;
  assert.ok(modalHtml.includes('Lốp xe trước (Front Tire)'));
  assert.ok(modalHtml.includes('Lốp xe sau (Rear Tire)'));
});


