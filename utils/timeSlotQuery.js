/**
 * 预约时间段（time_slots JSON）的日期筛选
 *
 * 时间段元素以日期开头，格式："YYYY-MM-DD HH:MM-HH:MM"。
 * 日期会拼进 SQL，因此只接受 YYYY-MM-DD。
 *
 * 区间判断：订单里任意一个时间段的日期落在闭区间内即命中。
 * 只传开始日或结束日时，只限制这一端。
 */

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const IDENT_REGEX = /^[A-Za-z0-9_]+$/;

/**
 * 校验日期格式
 * @param {string} date
 */
const assertDate = (date) => {
  if (!DATE_REGEX.test(String(date))) {
    throw new Error('日期格式不正确，请使用 YYYY-MM-DD 格式');
  }
};

/**
 * 订单任一时间段落在指定日期
 * @param {string} date - YYYY-MM-DD
 * @returns {string} SQL 条件
 */
const timeSlotOnDateSql = (date) => {
  assertDate(date);
  return `JSON_SEARCH(time_slots, 'one', '${date}%', NULL, '$[*]') IS NOT NULL`;
};

/**
 * 订单任一时间段的日期落在闭区间内
 * JSON_TABLE 不能直接引用外层查询的列，因此按主键回到本表再展开时间段。
 * @param {Object} params
 * @param {string} params.table - 物理表名
 * @param {string} params.alias - Sequelize 主查询中的表别名
 * @param {string} [params.startDate] - 开始日期（含）
 * @param {string} [params.endDate] - 结束日期（含）
 * @returns {string} SQL 条件
 */
const timeSlotDateRangeSql = ({ table, alias, startDate, endDate }) => {
  const conditions = [];
  if (startDate) {
    assertDate(startDate);
    conditions.push(`LEFT(jt.slot, 10) >= '${startDate}'`);
  }
  if (endDate) {
    assertDate(endDate);
    conditions.push(`LEFT(jt.slot, 10) <= '${endDate}'`);
  }
  if (conditions.length === 0) {
    throw new Error('请指定日期范围');
  }
  if (!IDENT_REGEX.test(table) || !IDENT_REGEX.test(alias)) {
    throw new Error('日期筛选参数不正确');
  }

  return `EXISTS (
    SELECT 1
    FROM \`${table}\` AS slot_row
    JOIN JSON_TABLE(slot_row.time_slots, '$[*]' COLUMNS (slot VARCHAR(64) PATH '$')) AS jt
    WHERE slot_row.id = \`${alias}\`.id
      AND ${conditions.join(' AND ')}
  )`;
};

/**
 * 订单最早一个预约日期落在闭区间内
 * 金额统计用：整单只归属 time_slots 里最早的日期，与数组存放顺序无关。
 * JSON_TABLE 不能直接引用外层查询的列，因此按主键回到本表再展开时间段。
 * @param {Object} params
 * @param {string} params.table - 物理表名
 * @param {string} params.alias - Sequelize 主查询中的表别名
 * @param {string} [params.startDate] - 开始日期（含）
 * @param {string} [params.endDate] - 结束日期（含）
 * @returns {string} SQL 条件
 */
const earliestTimeSlotDateRangeSql = ({ table, alias, startDate, endDate }) => {
  if (!IDENT_REGEX.test(table) || !IDENT_REGEX.test(alias)) {
    throw new Error('日期筛选参数不正确');
  }
  const earliestDate = `(
    SELECT MIN(LEFT(jt.slot, 10))
    FROM \`${table}\` AS slot_row
    JOIN JSON_TABLE(slot_row.time_slots, '$[*]' COLUMNS (slot VARCHAR(64) PATH '$')) AS jt
    WHERE slot_row.id = \`${alias}\`.id
  )`;
  const conditions = [];
  if (startDate) {
    assertDate(startDate);
    conditions.push(`${earliestDate} >= '${startDate}'`);
  }
  if (endDate) {
    assertDate(endDate);
    conditions.push(`${earliestDate} <= '${endDate}'`);
  }
  if (conditions.length === 0) {
    throw new Error('请指定日期范围');
  }
  return conditions.join(' AND ');
};

module.exports = {
  timeSlotOnDateSql,
  timeSlotDateRangeSql,
  earliestTimeSlotDateRangeSql
};
