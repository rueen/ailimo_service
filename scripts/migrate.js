/**
 * 数据库迁移执行器
 *
 * 背景：
 *   项目此前同时存在两套建表机制：
 *     1. database/sync.js 使用 sequelize.sync({ alter: true })，会按模型定义重写
 *        列的注释、默认值与位置，从而覆盖手写迁移里的 COMMENT / AFTER；
 *        且该脚本的输出版本清单里遗漏了 order_price_logs，已与实际脱节。
 *     2. database/migrations/*.sql 手写幂等迁移，但没有任何代码负责执行，
 *        完全依赖人工，部署时必然遗漏。
 *
 *   本脚本负责统一执行 migrations 目录下的 SQL，并把执行记录写入
 *   schema_migrations 表，做到：
 *     - 自动发现、按版本号顺序执行
 *     - 已执行的版本自动跳过（幂等）
 *     - 执行历史可查询
 *
 * 使用：
 *   npm run migrate          执行所有待执行迁移
 *   npm run migrate -- --dry 仅列出待执行迁移，不实际执行
 *   npm run migrate -- --status 查看所有迁移的执行状态
 *
 * 注意：
 *   MySQL 的 DDL 语句（CREATE / ALTER / DROP）会隐式提交事务，无法回滚。
 *   因此单个迁移文件执行失败时，可能留下"部分生效"的状态；所有迁移文件
 *   都按幂等方式编写（先判断存在再变更），失败后修复并重新执行即可。
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('../config/database');

/** 迁移文件目录 */
const MIGRATIONS_DIR = path.join(__dirname, '..', 'database', 'migrations');

/** 迁移执行记录表名 */
const TRACKING_TABLE = 'schema_migrations';

/**
 * 建立数据库连接
 * @returns {Promise<Object>} mysql2 连接对象
 */
const createConnection = async () => mysql.createConnection({
  host: config.host,
  port: config.port,
  user: config.username,
  password: config.password,
  database: config.database,
  multipleStatements: true,
  charset: 'utf8mb4'
});

/**
 * 确保迁移执行记录表存在
 * @param {Object} connection - 数据库连接
 * @returns {Promise<void>}
 */
const ensureTrackingTable = async (connection) => {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS \`${TRACKING_TABLE}\` (
      \`version\` VARCHAR(200) NOT NULL COMMENT '迁移版本（文件名）',
      \`checksum\` CHAR(64) NOT NULL COMMENT '文件内容 SHA-256，用于发现已执行文件被修改',
      \`applied_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '执行时间',
      \`duration_ms\` INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '执行耗时（毫秒）',
      PRIMARY KEY (\`version\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='数据库迁移执行记录表'
  `);
};

/**
 * 计算文件内容校验和
 * @param {String} content - 文件内容
 * @returns {String} SHA-256 十六进制摘要
 */
const checksumOf = (content) => require('crypto').createHash('sha256').update(content).digest('hex');

/**
 * 读取所有迁移文件，按文件名升序排列
 * 文件名以日期开头（如 20261210_add_equipment_pricing.sql），字典序即时间序
 * @returns {Array<{ version: String, filePath: String, content: String, checksum: String }>}
 */
const loadMigrationFiles = () => {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    return [];
  }
  return fs.readdirSync(MIGRATIONS_DIR)
    .filter(name => name.toLowerCase().endsWith('.sql'))
    .sort()
    .map(name => {
      const filePath = path.join(MIGRATIONS_DIR, name);
      const content = fs.readFileSync(filePath, 'utf8');
      return { version: name, filePath, content, checksum: checksumOf(content) };
    });
};

/**
 * 查询已执行的迁移记录
 * @param {Object} connection - 数据库连接
 * @returns {Promise<Map<String, Object>>} version -> 记录
 */
const loadAppliedMigrations = async (connection) => {
  const [rows] = await connection.query(
    `SELECT \`version\`, \`checksum\`, \`applied_at\`, \`duration_ms\` FROM \`${TRACKING_TABLE}\``
  );
  return new Map(rows.map(row => [row.version, row]));
};

/**
 * 执行单个迁移文件
 * @param {Object} connection - 数据库连接
 * @param {Object} migration - 迁移文件信息
 * @returns {Promise<Number>} 耗时（毫秒）
 */
const runMigration = async (connection, migration) => {
  const startedAt = Date.now();
  try {
    await connection.query(migration.content);
  } catch (err) {
    err.message = `迁移 ${migration.version} 执行失败：${err.message}`;
    throw err;
  }
  return Date.now() - startedAt;
};

/**
 * 记录迁移执行结果
 * @param {Object} connection - 数据库连接
 * @param {Object} migration - 迁移文件信息
 * @param {Number} durationMs - 耗时
 * @returns {Promise<void>}
 */
const recordMigration = async (connection, migration, durationMs) => {
  await connection.query(
    `INSERT INTO \`${TRACKING_TABLE}\` (\`version\`, \`checksum\`, \`duration_ms\`) VALUES (?, ?, ?)`,
    [migration.version, migration.checksum, durationMs]
  );
};

/**
 * 格式化时间为 YYYY-MM-DD HH:mm:ss
 * @param {Date|String} value - 时间值
 * @returns {String}
 */
const formatTime = (value) => {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} `
    + `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
};

/**
 * 打印迁移状态表
 * @param {Array} migrations - 全部迁移文件
 * @param {Map} applied - 已执行记录
 * @returns {void}
 */
const printStatus = (migrations, applied) => {
  if (migrations.length === 0) {
    console.log('migrations 目录下没有 .sql 文件');
    return;
  }
  // 中文在终端占两列，这里按显示宽度手动对齐
  const pad = (text, width) => {
    const displayWidth = [...String(text)].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
    return String(text) + ' '.repeat(Math.max(0, width - displayWidth));
  };

  console.log('\n迁移状态：');
  console.log('-'.repeat(96));
  console.log(pad('状态', 8) + pad('版本', 56) + '执行时间');
  console.log('-'.repeat(96));
  migrations.forEach(migration => {
    const record = applied.get(migration.version);
    const status = record ? '已执行' : '待执行';
    console.log(pad(status, 8) + pad(migration.version, 56) + formatTime(record?.applied_at));
  });
  console.log('-'.repeat(96));
};

/**
 * 迁移文件中的破坏性语句模式
 *
 * 这些语句会不可逆地丢失数据。执行前必须显式确认，
 * 避免在自动化部署中"顺手"把已有数据删掉。
 */
const DESTRUCTIVE_PATTERNS = [
  { regex: /DROP\s+TABLE/i, label: 'DROP TABLE' },
  { regex: /DROP\s+COLUMN/i, label: 'DROP COLUMN' },
  { regex: /TRUNCATE\s+TABLE/i, label: 'TRUNCATE TABLE' },
  { regex: /DELETE\s+FROM/i, label: 'DELETE FROM' }
];

/**
 * 检测迁移文件中的破坏性语句
 * @param {String} content - SQL 内容
 * @returns {Array<String>} 命中的语句类型
 */
const detectDestructive = (content) => {
  // 去掉注释行，避免说明文字里的 DROP 造成误报
  const stripped = content
    .split('\n')
    .filter(line => !line.trim().startsWith('--') && !line.trim().startsWith('/*') && !line.trim().startsWith('*'))
    .join('\n');
  return DESTRUCTIVE_PATTERNS
    .filter(({ regex }) => regex.test(stripped))
    .map(({ label }) => label);
};

/**
 * 基线模式：把历史迁移登记为"已执行"，但不实际执行
 *
 * 适用场景：已有数据的数据库（尤其是线上）首次接入迁移执行器。
 * 这些迁移在历史上已通过人工方式执行过，若重新执行，
 * 其中的 DROP COLUMN / DROP TABLE 会造成数据丢失。
 *
 * ⚠️ 必须用 --until 明确指定截止迁移：
 *    只有"版本号 <= until"的迁移会被登记为已执行。
 *    不指定截止点时会拒绝执行——因为执行器无法判断哪些迁移真的在目标库跑过，
 *    一旦把尚未执行的新迁移（例如刚新增的建表脚本）误登记为已执行，
 *    该迁移将永远不会被执行，导致缺表/缺列。
 *
 * @param {Object} connection - 数据库连接
 * @param {Array} migrations - 全部迁移文件（已按版本升序）
 * @param {Map} applied - 已执行记录
 * @param {String|null} untilVersion - 截止迁移版本（包含该版本）
 * @param {Boolean} confirmed - 是否已通过 --yes 确认
 * @returns {Promise<void>}
 */
const baselineMigrations = async (connection, migrations, applied, untilVersion, confirmed) => {
  const pendingAll = migrations.filter(migration => !applied.has(migration.version));

  if (pendingAll.length === 0) {
    console.log('✓ 没有需要基线化的迁移（全部已有记录）');
    return;
  }

  // 未指定截止点：列出全部待登记项供参考，但拒绝执行
  if (!untilVersion) {
    console.error('\n✗ 缺少 --until 参数。基线操作必须明确指定截止到哪个迁移。\n');
    console.error('当前未登记为"已执行"的迁移：');
    pendingAll.forEach(migration => {
      const destructive = detectDestructive(migration.content);
      const flag = destructive.length > 0 ? `  ⚠ 含破坏性语句：${destructive.join(', ')}` : '';
      console.error(`  - ${migration.version}${flag}`);
    });
    console.error('\n请确认这些迁移中，哪些在目标库中【已经执行过】，把它们连同更早的版本一起基线化。');
    console.error('例如只把历史迁移登记为已执行、保留最新迁移待执行：');
    console.error('  npm run migrate -- --baseline --until <最后一个已执行的迁移文件名> --yes\n');
    console.error('执行器不会替你判断，因为误把一个尚未执行的迁移登记为"已执行"，');
    console.error('该迁移将永远不会被执行，导致缺表或缺列。');
    process.exit(1);
  }

  // 校验截止版本存在
  const untilIndex = migrations.findIndex(migration => migration.version === untilVersion);
  if (untilIndex === -1) {
    const available = migrations.map(m => `  - ${m.version}`).join('\n');
    throw new Error(`--until 指定的迁移不存在：${untilVersion}\n可用的迁移版本：\n${available}`);
  }

  // 只登记 截止版本 及更早的待执行迁移
  const pending = pendingAll.filter(
    migration => migrations.indexOf(migration) <= untilIndex
  );

  if (pending.length === 0) {
    console.log(`✓ 截止到 ${untilVersion} 的迁移均已登记，无需基线化`);
  } else {
    console.log(`\n即将把以下 ${pending.length} 个迁移登记为"已执行"（不会实际执行 SQL）：`);
    pending.forEach(migration => {
      const destructive = detectDestructive(migration.content);
      const flag = destructive.length > 0 ? `  ⚠ 含破坏性语句：${destructive.join(', ')}` : '';
      console.log(`  - ${migration.version}${flag}`);
    });
  }

  // 明确提示哪些迁移会被保留为待执行
  const stillPending = pendingAll.filter(
    migration => migrations.indexOf(migration) > untilIndex
  );
  if (stillPending.length > 0) {
    console.log('\n以下迁移【不会】被基线化，将在 npm run migrate 时真正执行：');
    stillPending.forEach(migration => console.log(`  - ${migration.version}`));
  }

  if (!confirmed) {
    console.log('\n这是预演。确认清单无误后请加 --yes 实际写入基线记录：');
    console.log(`  npm run migrate -- --baseline --until ${untilVersion} --yes`);
    return;
  }

  for (const migration of pending) {
    await connection.query(
      `INSERT INTO \`${TRACKING_TABLE}\` (\`version\`, \`checksum\`, \`duration_ms\`) VALUES (?, ?, 0)`,
      [migration.version, migration.checksum]
    );
    console.log(`  ✓ 已登记 ${migration.version}`);
  }
  console.log(`\n✓ 基线完成：登记 ${pending.length} 个迁移`);
  if (stillPending.length > 0) {
    console.log(`  下一步执行：npm run migrate（将执行 ${stillPending.length} 个新迁移）`);
  }
};

/**
 * 主流程
 * @returns {Promise<void>}
 */
const main = async () => {
  const args = process.argv.slice(2);
  const isDryRun = args.includes('--dry');
  const isStatusOnly = args.includes('--status');
  const isBaseline = args.includes('--baseline');
  const isConfirmed = args.includes('--yes');
  const allowDestructive = args.includes('--allow-destructive');

  /**
   * 解析 --until <version> 参数
   * 支持 --until=xxx 与 --until xxx 两种写法
   * @returns {String|null}
   */
  const parseUntil = () => {
    const eqArg = args.find(arg => arg.startsWith('--until='));
    if (eqArg) return eqArg.slice('--until='.length);
    const idx = args.indexOf('--until');
    if (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--')) {
      return args[idx + 1];
    }
    return null;
  };
  const untilVersion = parseUntil();

  const migrations = loadMigrationFiles();
  const connection = await createConnection();

  try {
    await ensureTrackingTable(connection);
    const applied = await loadAppliedMigrations(connection);

    // 校验已执行的迁移文件是否被修改：已执行文件的改动不会自动重新生效
    migrations.forEach(migration => {
      const record = applied.get(migration.version);
      if (record && record.checksum !== migration.checksum) {
        console.warn(
          `⚠️  警告：${migration.version} 已执行过，但文件内容已被修改。\n` +
          `    已执行的迁移不会重新运行，请新增一个迁移文件来变更数据库结构。`
        );
      }
    });

    if (isStatusOnly) {
      printStatus(migrations, applied);
      return;
    }

    // 基线模式：只登记不执行，用于已有数据的数据库首次接入迁移执行器
    // 必须用 --until 明确指定截止迁移，避免把尚未执行的新迁移误标为已执行
    if (isBaseline) {
      await baselineMigrations(connection, migrations, applied, untilVersion, isConfirmed);
      return;
    }

    const pending = migrations.filter(migration => !applied.has(migration.version));

    if (pending.length === 0) {
      console.log(`✓ 没有待执行的迁移（共 ${migrations.length} 个迁移文件，全部已执行）`);
      return;
    }

    if (isDryRun) {
      console.log(`待执行迁移（${pending.length} 个）：`);
      pending.forEach(migration => {
        const destructive = detectDestructive(migration.content);
        const flag = destructive.length > 0 ? `  ⚠ 含破坏性语句：${destructive.join(', ')}` : '';
        console.log(`  - ${migration.version}${flag}`);
      });
      return;
    }

    // 破坏性语句预检：默认拒绝执行，必须显式确认
    const destructivePending = pending
      .map(migration => ({ migration, types: detectDestructive(migration.content) }))
      .filter(item => item.types.length > 0);

    if (destructivePending.length > 0 && !allowDestructive) {
      console.error('\n✗ 以下迁移包含破坏性语句（会不可逆地删除数据）：');
      destructivePending.forEach(({ migration, types }) => {
        console.error(`  - ${migration.version}：${types.join(', ')}`);
      });
      console.error('\n如果这些迁移在目标库中已经执行过（例如线上库），请不要重新执行，改用基线模式：');
      console.error('  1) 先预演，查看全部未登记的迁移清单：');
      console.error('     npm run migrate -- --baseline');
      console.error('  2) 确定"最后一个已执行过的迁移"后，带 --until 写入基线：');
      console.error('     npm run migrate -- --baseline --until <最后一个已执行的迁移文件名> --yes');
      console.error('  3) 再执行本次真正的新迁移：npm run migrate\n');
      console.error('如果确认目标库是空库或数据可丢弃，再加 --allow-destructive 执行：');
      console.error('  npm run migrate -- --allow-destructive\n');
      process.exit(1);
    }

    console.log(`开始执行 ${pending.length} 个迁移...`);
    for (const migration of pending) {
      const durationMs = await runMigration(connection, migration);
      await recordMigration(connection, migration, durationMs);
      console.log(`  ✓ ${migration.version}（${durationMs}ms）`);
    }
    console.log(`\n✓ 全部完成：成功执行 ${pending.length} 个迁移`);
  } finally {
    await connection.end();
  }
};

main().catch(err => {
  console.error(`\n✗ 迁移失败：${err.message}`);
  process.exit(1);
});
