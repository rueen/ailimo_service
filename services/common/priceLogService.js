/**
 * 订单价格日志服务（调价审计）
 *
 * 记录时机：
 *   - 下单（用户/管理员）：action = create，记录初始定价
 *   - 管理员编辑订单导致价格字段变化：
 *       手动调价 / 修改调整金额 -> adjust
 *       清除调整金额           -> clear_adjust
 *       仅计算金额变化（改设备/时间段/用户或强制重算） -> recalculate
 * 日志须与订单写入处于同一事务，保证“有改价必有日志”。
 */
const db = require('../../models');
const { isBlank } = require('../../utils/money');

/** 业务类型 */
const ORDER_TYPE = {
  EQUIPMENT: 'equipment',
  EXPERIMENT: 'experiment',
  ANIMAL: 'animal'
};

/** 操作类型 */
const ACTION = {
  CREATE: 'create',
  ADJUST: 'adjust',
  CLEAR_ADJUST: 'clear_adjust',
  RECALCULATE: 'recalculate',
  UPDATE_REASON: 'update_reason'
};

const ACTION_TEXT = {
  [ACTION.CREATE]: '下单定价',
  [ACTION.ADJUST]: '手动调价',
  [ACTION.CLEAR_ADJUST]: '取消调价',
  [ACTION.RECALCULATE]: '重新计算',
  [ACTION.UPDATE_REASON]: '修改调价说明'
};

/** 操作人类型 */
const OPERATOR_TYPE = {
  USER: 0,
  ADMIN: 1
};

/** 价格快照字段 */
const SNAPSHOT_FIELDS = ['unit_price', 'original_amount', 'discount_rate', 'calculated_amount', 'manual_amount', 'amount'];

const toNumberOrNull = (v) => (isBlank(v) ? null : Number(v));
const money = (v) => (isBlank(v) ? '无' : `¥${Number(v).toFixed(2)}`);
const discount = (v) => (isBlank(v) || Number(v) >= 100 ? '无折扣' : `${Number((Number(v) / 10).toFixed(2))}折`);

/**
 * 计价数量字段名
 *
 * 各业务的计价数量语义不同：设备预约是"时间段数"、动物订购是"数量(只)"、
 * 实验代操作是"动物数量(只)"。统一使用中性的 count 作为快照键，
 * 避免日志里出现 slot_count: 5 却表示"5 只鼠"这类误导性字段。
 */
const COUNT_FIELD = 'count';

/**
 * 从订单对象中提取价格快照
 * @param {Object} order - 订单实例或普通对象
 * @param {Number} [count] - 计价数量（设备预约=时间段数，动物订购=数量）
 * @returns {Object}
 */
const pickSnapshot = (order, count) => {
  const source = order && typeof order.get === 'function' ? order.get({ plain: true }) : (order || {});
  const snapshot = {};
  SNAPSHOT_FIELDS.forEach(field => {
    snapshot[field] = toNumberOrNull(source[field]);
  });
  if (count !== undefined) snapshot[COUNT_FIELD] = count;
  return snapshot;
};

/**
 * 读取快照中的计价数量
 *
 * 兼容历史日志：改造前使用 slot_count 作为键名，新日志使用 count。
 * 展示历史日志时回退读取旧键，保证不出现"数量丢失"。
 *
 * @param {Object} snapshot - 价格快照
 * @returns {Number|undefined}
 */
const readCount = (snapshot) => {
  if (!snapshot) return undefined;
  if (snapshot[COUNT_FIELD] !== undefined) return snapshot[COUNT_FIELD];
  return snapshot.slot_count;
};

/**
 * 两个快照是否一致（价格字段 + 计价数量）
 *
 * 计价数量必须参与比较：金额相同但数量变化（如单价 100×2 变成 50×4）
 * 同样是实质性的定价变更，需要留痕。
 */
const isSameSnapshot = (a, b) => (
  SNAPSHOT_FIELDS.every(field => a[field] === b[field])
  && readCount(a) === readCount(b)
);

/**
 * 计算明细文本：单价 ¥150.00 × 4 = ¥600.00，8.5折，计算金额 ¥510.00
 */
const calcDetailText = (s) => {
  if (isBlank(s.unit_price)) return '未定价（询价）';
  const count = readCount(s);
  const qty = count !== undefined && count !== null ? ` × ${count}` : '';
  return `单价 ${money(s.unit_price)}${qty} = ${money(s.original_amount)}，${discount(s.discount_rate)}，计算金额 ${money(s.calculated_amount)}`;
};

/**
 * 根据前后快照判断操作类型
 */
const resolveAction = (before, after) => {
  if (before.manual_amount !== after.manual_amount) {
    return isBlank(after.manual_amount) ? ACTION.CLEAR_ADJUST : ACTION.ADJUST;
  }
  return ACTION.RECALCULATE;
};

/**
 * 生成变更说明
 */
const buildDescription = (action, before, after, reasonChange) => {
  if (action === ACTION.UPDATE_REASON) {
    return `调价说明：${reasonChange.from || '无'} → ${reasonChange.to || '无'}（订单金额 ${money(after.amount)} 未变）`;
  }
  if (action === ACTION.CREATE) {
    let text = `下单定价：${calcDetailText(after)}`;
    if (!isBlank(after.manual_amount)) text += `；调整金额 ${money(after.manual_amount)}`;
    return `${text}；订单金额 ${money(after.amount)}`;
  }

  const parts = [];
  if (action === ACTION.ADJUST) {
    parts.push(`调整金额 ${money(before.manual_amount)} → ${money(after.manual_amount)}`);
  } else if (action === ACTION.CLEAR_ADJUST) {
    parts.push(`取消调整金额 ${money(before.manual_amount)}，恢复为计算金额`);
  }
  if (before.calculated_amount !== after.calculated_amount
    || before.unit_price !== after.unit_price
    || before.discount_rate !== after.discount_rate
    || readCount(before) !== readCount(after)) {
    parts.push(`重新计算：${calcDetailText(before)} → ${calcDetailText(after)}`);
  }
  parts.push(`订单金额 ${money(before.amount)} → ${money(after.amount)}`);
  if (reasonChange) {
    parts.push(`调价说明 ${reasonChange.from || '无'} → ${reasonChange.to || '无'}`);
  }
  return parts.join('；');
};

/**
 * 获取操作人名称快照
 */
const getOperatorName = async (operatorType, operatorId, transaction) => {
  if (!operatorId) return null;
  if (operatorType === OPERATOR_TYPE.ADMIN) {
    const admin = await db.Administrator.findByPk(operatorId, { attributes: ['id', 'username'], transaction });
    return admin ? admin.username : null;
  }
  const user = await db.User.findByPk(operatorId, { attributes: ['id', 'name'], transaction });
  return user ? user.name : null;
};

/**
 * 写入日志
 */
const writeLog = async ({ orderType, order, action, before, after, reason, reasonChange, operatorType, operatorId, transaction }) => {
  return db.OrderPriceLog.create({
    order_type: orderType,
    order_id: order.id,
    order_sn: order.order_sn || null,
    action,
    before_amount: before ? before.amount : null,
    after_amount: after.amount,
    before_snapshot: before,
    after_snapshot: after,
    description: buildDescription(action, before, after, reasonChange).slice(0, 500),
    reason: isBlank(reason) ? null : String(reason).slice(0, 200),
    operator_type: operatorType,
    operator_id: operatorId || null,
    operator_name: await getOperatorName(operatorType, operatorId, transaction)
  }, { transaction });
};

/**
 * 记录下单定价
 * @param {Object} params
 * @param {String} params.orderType - 业务类型
 * @param {Object} params.order - 已创建的订单
 * @param {Number} [params.count] - 计价数量（设备预约=时间段数，动物订购=数量）
 * @param {String} [params.reason] - 调价原因（下单即带调整金额时）
 * @param {Number} params.operatorType - 操作人类型
 * @param {Number} params.operatorId - 操作人ID
 * @param {Object} params.transaction - 事务
 */
const recordCreate = async ({ orderType, order, count, reason, operatorType, operatorId, transaction }) => {
  const after = pickSnapshot(order, count);
  return writeLog({ orderType, order, action: ACTION.CREATE, before: null, after, reason, operatorType, operatorId, transaction });
};

/**
 * 记录价格变更（价格字段与调价说明都无变化时不写日志）
 * @param {Object} params
 * @param {Object} params.before - 变更前快照（pickSnapshot 结果）
 * @param {String|null} [params.beforeReason] - 变更前的调价说明
 * @param {Object} params.order - 变更后的订单
 * @param {Number} [params.count] - 变更后计价数量（设备预约=时间段数，动物订购=数量）
 * @param {String|null} [params.reason] - 变更后的调价说明
 * @returns {Promise<Object|null>}
 */
const recordChange = async ({ orderType, order, before, beforeReason = null, count, reason, operatorType, operatorId, transaction }) => {
  const after = pickSnapshot(order, count);
  const reasonFrom = isBlank(beforeReason) ? null : beforeReason;
  const reasonTo = isBlank(reason) ? null : reason;

  if (isSameSnapshot(before, after)) {
    // 金额未变但调价说明被修改：同样需要留痕
    if (reasonFrom === reasonTo) return null;
    return writeLog({
      orderType, order, action: ACTION.UPDATE_REASON, before, after,
      reason: reasonTo, reasonChange: { from: reasonFrom, to: reasonTo },
      operatorType, operatorId, transaction
    });
  }

  const action = resolveAction(before, after);
  const reasonChanged = reasonFrom !== reasonTo;
  // 调价说明只归属于“手动调价”或本次确有修改的说明，重新计算/取消调价不沿用旧说明
  const logReason = action === ACTION.ADJUST || (reasonChanged && reasonTo) ? reasonTo : null;
  return writeLog({
    orderType, order, action, before, after, reason: logReason,
    reasonChange: reasonChanged ? { from: reasonFrom, to: reasonTo } : null,
    operatorType, operatorId, transaction
  });
};

/**
 * 查询订单价格日志（按时间倒序）
 * @param {String} orderType
 * @param {Number} orderId
 * @returns {Promise<Array>}
 */
const getOrderLogs = async (orderType, orderId) => {
  const logs = await db.OrderPriceLog.findAll({
    where: { order_type: orderType, order_id: orderId },
    order: [['created_at', 'DESC'], ['id', 'DESC']]
  });
  return logs.map(log => {
    const data = log.toJSON();
    data.action_text = ACTION_TEXT[data.action] || data.action;
    data.operator_type_text = data.operator_type === OPERATOR_TYPE.ADMIN ? '管理员' : '用户';
    return data;
  });
};

module.exports = {
  ORDER_TYPE,
  ACTION,
  OPERATOR_TYPE,
  pickSnapshot,
  recordCreate,
  recordChange,
  getOrderLogs
};
