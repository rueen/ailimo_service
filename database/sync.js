/**
 * 数据库表同步脚本（仅用于本地空库初始化）
 *
 * ⚠️ 重要：本脚本使用 sequelize.sync({ alter: true })，会按模型定义重写列的
 *    类型、注释、默认值与位置，从而覆盖 database/migrations/*.sql 里精心编写的
 *    COMMENT / AFTER。**禁止在生产环境执行本脚本。**
 *
 * 生产环境与已有数据的开发环境，表结构变更一律通过迁移完成：
 *
 *     npm run migrate                执行所有待执行迁移
 *     npm run migrate -- --status    查看迁移执行状态
 *     npm run migrate -- --dry       仅列出待执行迁移
 *
 * 本脚本也不再输出手写的表清单（此前遗漏了 order_price_logs，已与实际脱节），
 * 改为直接输出 Sequelize 注册的所有模型对应的表名。
 */
require('dotenv').config();
const db = require('../models');

async function syncDatabase() {
  // 仅在明确声明为开发/测试环境时才允许执行。
  // 不能只判断 production：如果线上进程没设置 NODE_ENV，
  // 该检查会失效并真的跑 alter: true，覆盖迁移定义的列注释与位置。
  const env = process.env.NODE_ENV;
  const allowedEnvs = ['development', 'test'];

  if (!allowedEnvs.includes(env)) {
    console.error(`✗ 当前 NODE_ENV=${env === undefined ? '(未设置)' : env}，禁止执行 sync.js。`);
    console.error('  本脚本使用 sequelize.sync({ alter: true })，会按模型重写列的类型、注释、默认值与位置，');
    console.error('  覆盖 database/migrations 中定义的 COMMENT / AFTER，只适用于本地空库初始化。');
    console.error('  生产环境与已有数据的环境请使用：npm run migrate');
    process.exit(1);
  }

  // 第二道保护：与 NODE_ENV 无关，直接看数据库里是否已有业务数据。
  // 场景：部署时直接 cp .env.example .env（NODE_ENV=development），
  // 此时仅靠环境变量判断会放行。库里只要有真实数据就一律拒绝。
  //
  // 不能只查 users —— 空库也可能先导入设备、时间段、组织架构等基础数据，
  // 这些同样是"不能再用 alter 覆盖"的存量数据。
  try {
    const CHECK_TABLES = [
      'users', 'equipment', 'equipment_reservations',
      'cage_reservations', 'experiment_operations',
      'animal_orders', 'reagent_orders', 'administrators'
    ];
    const found = [];
    for (const table of CHECK_TABLES) {
      try {
        const [[row]] = await db.sequelize.query(
          `SELECT COUNT(*) AS cnt FROM \`${table}\``
        );
        if (Number(row.cnt) > 0) found.push(`${table}(${row.cnt})`);
      } catch (err) {
        // 表不存在说明还没初始化，跳过
        if (!/doesn't exist|Unknown table/i.test(err.message)) throw err;
      }
    }
    if (found.length > 0) {
      console.error(`✗ 目标数据库已有业务数据，禁止执行 sync.js：${found.join('、')}`);
      console.error('  sync(alter: true) 只用于空库初始化。已有数据的环境请使用：npm run migrate');
      process.exit(1);
    }
  } catch (err) {
    console.error(`✗ 预检查失败：${err.message}`);
    console.error('  无法确认目标库是否为空，出于安全考虑终止执行。');
    process.exit(1);
  }

  try {
    console.log('开始同步数据库表结构（alter: true）...');
    console.log('⚠️  该操作仅适用于本地空库初始化，已有数据的环境请使用 npm run migrate。\n');

    await db.sequelize.sync({ alter: true });

    console.log('✓ 数据库表结构同步成功！\n');
    console.log('已同步以下表（由模型自动推导）：');
    Object.entries(db).forEach(([modelName, model]) => {
      if (model && typeof model.getTableName === 'function') {
        console.log(`- ${model.getTableName()} (${modelName})`);
      }
    });

    console.log('\n后续表结构变更请使用迁移脚本：npm run migrate');
    process.exit(0);
  } catch (error) {
    console.error('✗ 数据库表结构同步失败：', error);
    process.exit(1);
  }
}

syncDatabase();
