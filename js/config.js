/**
 * DuoSpace Configuration & Constants
 */
const CONFIG = {
  APP_VERSION: '3.1',
  STORAGE_KEY: 'duoSpaceData',
  USD_RATE_API: 'https://open.er-api.com/v6/latest/USD',
  D1_API_URL: 'https://duospace-api.duc-todo-api.workers.dev',

  VEHICLES: {
    NMAX: { plate: '', chassis: '' },
    Grande: { plate: '', chassis: '' },
  },

  // Categories definition
  CATEGORIES: {
    TODO: ['Việc nhà', 'Mun & Bông', 'Xe Máy', 'Sức Khỏe', 'Đầu tư', 'Khác'],
    EXPENSE: [
      '🍜 Ăn uống',
      '🏠 Nhà cửa',
      '🛒 Siêu thị',
      '🛵 Xe',
      '🐱 Mèo',
      '💊 Sức khỏe',
      '🎮 Giải trí',
      '💼 Đầu tư',
      '📦 Khác'
    ],
    INCOME: [
      '💼 Lương',
      '🎁 Thưởng',
      '📈 Đầu tư / Lãi',
      '📦 Khác'
    ],
    INVESTMENT: [
      '🪙 Crypto',
      '📈 Cổ phiếu',
      '🥇 Vàng',
      '💵 USD',
      '🏦 Tiết kiệm',
      '💼 Khác'
    ]
  },

  PRIORITIES: [
    { value: 'high', label: '🔴 Cao' },
    { value: 'medium', label: '🟡 Trung bình' },
    { value: 'low', label: '⚪ Thấp' }
  ],

  USERS: {
    D: { name: 'Phước Đức', short: 'Đức', symbol: 'Đ' },
    S: { name: 'Thu Sương', short: 'Sương', symbol: 'S' },
    Both: { name: 'Cả hai', short: 'Cả hai', symbol: 'Both' }
  }
};
