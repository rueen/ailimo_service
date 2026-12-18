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
const { isBlank, toCents, fromCents } = require('../../utils/money');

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
  if (source && ('overtime_calculated' in source || 'overtime_detail' in source)) {
    snapshot.overtime_calculated = toNumberOrNull(source.overtime_calculated);
    snapshot.overtime_manual_amount = toNumberOrNull(source.overtime_manual_amount);
    snapshot.overtime_detail = source.overtime_detail || null;
  }
  if (source && ('shipping_fee' in source || 'packaging_fee' in source)) {
    snapshot.shipping_fee = toNumberOrNull(source.shipping_fee);
    snapshot.packaging_fee = toNumberOrNull(source.packaging_fee);
  }
  if (source && ('shipping_adjusted' in source || 'packaging_adjusted' in source)) {
    snapshot.shipping_adjusted = Number(source.shipping_adjusted) === 1 ? 1 : 0;
    snapshot.packaging_adjusted = Number(source.packaging_adjusted) === 1 ? 1 : 0;
  }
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
/**
 * 加班明细签名。只比较会改变金额的字段，避免字段顺序差异造成误报。
 * @param {Array|null} detail
 * @returns {String}
 */
const overtimeSignature = (detail) => {
  if (!Array.isArray(detail)) return '';
  return detail.map((line) => [
    line.date, line.start, line.end, line.charge_type, line.actual_hours, line.amount
  ].join(',')).join(';');
};

const hasOvertime = (snapshot) => snapshot && Object.prototype.hasOwnProperty.call(snapshot, 'overtime_calculated');

/**
 * 快照是否带动物订购的运费、包装费
 * @param {Object} snapshot
 * @returns {Boolean}
 */
const hasAnimalFees = (snapshot) => snapshot && Object.prototype.hasOwnProperty.call(snapshot, 'shipping_fee');

/**
 * 运费或包装费是否变化
 * @param {Object} before
 * @param {Object} after
 * @returns {Boolean}
 */
const animalFeesDiffer = (before, after) => (
  hasAnimalFees(before) && hasAnimalFees(after) && (
    feeAmountDiffers(before, after, 'shipping_fee') || feeAmountDiffers(before, after, 'packaging_fee')
  )
);

/**
 * 运费或包装费的调价标记是否变化
 * @param {Object} before
 * @param {Object} after
 * @returns {Boolean}
 */
const animalFlagsDiffer = (before, after) => (
  Number(before?.shipping_adjusted) !== Number(after?.shipping_adjusted)
  || Number(before?.packaging_adjusted) !== Number(after?.packaging_adjusted)
);

/**
 * 金额没变，但这笔费用这次被记成了调价
 * @param {Object} before
 * @param {Object} after
 * @param {String} feeKey
 * @param {String} flagKey
 * @returns {Boolean}
 */
const feeKeptAsAdjustment = (before, after, feeKey, flagKey) => (
  !feeAmountDiffers(before, after, feeKey)
  && Number(before?.[flagKey]) !== 1
  && Number(after?.[flagKey]) === 1
);

/**
 * 某一项费用的金额是否变化。空和空视为相同。
 * @param {Object} before
 * @param {Object} after
 * @param {String} key
 * @returns {Boolean}
 */
const feeAmountDiffers = (before, after, key) => {
  if (!hasAnimalFees(before) || !hasAnimalFees(after)) return false;
  const left = before[key];
  const right = after[key];
  if (isBlank(left) && isBlank(right)) return false;
  if (isBlank(left) || isBlank(right)) return true;
  return toCents(left) !== toCents(right);
};

/**
 * 这项费用的变化是否算管理员手动调价。
 * 金额变了且调价标记为 1，或金额没变但这次被记成调价，都算手动调价。
 * 旧快照没有调价标记时，金额变了就按手动调价处理。
 * @param {Object} before
 * @param {Object} after
 * @param {String} feeKey
 * @param {String} flagKey
 * @returns {Boolean}
 */
const feeChangeIsManual = (before, after, feeKey, flagKey) => {
  const amountChanged = feeAmountDiffers(before, after, feeKey);
  const beforeFlag = Number(before?.[flagKey]) === 1;
  const afterFlag = Number(after?.[flagKey]) === 1;
  if (!amountChanged && beforeFlag === afterFlag) return false;
  if (!after || after[flagKey] === undefined) return amountChanged;
  return afterFlag && (amountChanged || !beforeFlag);
};

/**
 * 动物订单应付合计。订购金额未定价时为 null。没有运费字段的快照返回 null。
 * @param {Object|null} snapshot
 * @returns {Number|null}
 */
const payableAmount = (snapshot) => {
  if (!hasAnimalFees(snapshot) || isBlank(snapshot.amount)) return null;
  const shipping = isBlank(snapshot.shipping_fee) ? 0 : toCents(snapshot.shipping_fee);
  const packaging = isBlank(snapshot.packaging_fee) ? 0 : toCents(snapshot.packaging_fee);
  return fromCents(toCents(snapshot.amount) + shipping + packaging);
};

const isSameSnapshot = (a, b) => (
  SNAPSHOT_FIELDS.every(field => a[field] === b[field])
  && readCount(a) === readCount(b)
  && (!hasOvertime(a) && !hasOvertime(b) || (
    a.overtime_calculated === b.overtime_calculated
    && a.overtime_manual_amount === b.overtime_manual_amount
    && overtimeSignature(a.overtime_detail) === overtimeSignature(b.overtime_detail)
  ))
  && (!hasAnimalFees(a) && !hasAnimalFees(b) || (
    !animalFeesDiffer(a, b) && !animalFlagsDiffer(a, b)
  ))
);

/**
 * 计算明细文本：单价 ¥150.00 × 4 = ¥600.00，8.5折，计算金额 ¥510.00
 */
const calcDetailText = (s) => {
  if (isBlank(s.unit_price)) return '未定价（询价）';
  const count = readCount(s);
  const qty = count !== undefined && count !== null ? ` × ${count}` : '';
  const base = `单价 ${money(s.unit_price)}${qty} = ${money(s.original_amount)}，${discount(s.discount_rate)}，计算金额 ${money(s.calculated_amount)}`;
  if (!hasOvertime(s)) return base;
  const overtime = isBlank(s.overtime_calculated) ? '加班费询价' : `加班费 ${money(s.overtime_calculated)}`;
  return `${base}；${overtime}`;
};

/**
 * 根据前后快照判断操作类型
 */
const resolveAction = (before, after) => {
  const manualChanged = before.manual_amount !== after.manual_amount
    || before.overtime_manual_amount !== after.overtime_manual_amount;
  const shippingManual = feeChangeIsManual(before, after, 'shipping_fee', 'shipping_adjusted');
  const packagingManual = feeChangeIsManual(before, after, 'packaging_fee', 'packaging_adjusted');
  if (!manualChanged && !shippingManual && !packagingManual) return ACTION.RECALCULATE;
  const hadManual = !isBlank(before.manual_amount) || !isBlank(before.overtime_manual_amount);
  const hasManual = !isBlank(after.manual_amount) || !isBlank(after.overtime_manual_amount);
  if (manualChanged && hadManual && !hasManual && !shippingManual && !packagingManual) return ACTION.CLEAR_ADJUST;
  return ACTION.ADJUST;
};

/**
 * 一侧费用在调整前、后的实际金额。
 * 手工金额为空时，实际金额是计算金额，不能把空的手工栏记成「无」。
 * @param {Number|null} manualAmount
 * @param {Number|null} calculatedAmount
 * @returns {Number|null}
 */
const effectiveFee = (manualAmount, calculatedAmount) => (
  isBlank(manualAmount) ? calculatedAmount : manualAmount
);

/**
 * 生成变更说明
 */
const buildDescription = (action, before, after, reasonChange) => {
  if (action === ACTION.UPDATE_REASON) {
    return `调价说明：${reasonChange.from || '无'} → ${reasonChange.to || '无'}（订单金额 ${money(after.amount)} 未变）`;
  }
  if (action === ACTION.CREATE) {
    let text = `下单定价：${calcDetailText(after)}`;
    if (hasOvertime(after)) {
      if (!isBlank(after.manual_amount)) text += `；操作费调整 ${money(after.manual_amount)}`;
      if (!isBlank(after.overtime_manual_amount)) text += `；加班费调整 ${money(after.overtime_manual_amount)}`;
    } else if (!isBlank(after.manual_amount)) {
      text += `；调整金额 ${money(after.manual_amount)}`;
    }
    if (hasAnimalFees(after)) {
      text += `；运费 ${money(after.shipping_fee)}；包装费 ${money(after.packaging_fee)}`;
    }
    const payable = payableAmount(after);
    return `${text}；订单金额 ${money(after.amount)}${payable === null ? '' : `；应付合计 ${money(payable)}`}`;
  }

  const parts = [];
  const overtimeOrder = hasOvertime(before) || hasOvertime(after);
  if (action === ACTION.ADJUST) {
    if (overtimeOrder) {
      if (before.manual_amount !== after.manual_amount) {
        parts.push(`操作费调整 ${money(effectiveFee(before.manual_amount, before.calculated_amount))} → ${money(effectiveFee(after.manual_amount, after.calculated_amount))}`);
      }
      if (before.overtime_manual_amount !== after.overtime_manual_amount) {
        parts.push(`加班费调整 ${money(effectiveFee(before.overtime_manual_amount, before.overtime_calculated))} → ${money(effectiveFee(after.overtime_manual_amount, after.overtime_calculated))}`);
      }
    } else if (before.manual_amount !== after.manual_amount) {
      parts.push(`调整金额 ${money(before.manual_amount)} → ${money(after.manual_amount)}`);
    }
  } else if (action === ACTION.CLEAR_ADJUST) {
    if (overtimeOrder) {
      if (!isBlank(before.manual_amount)) {
        parts.push(`取消操作费调整 ${money(before.manual_amount)}，恢复为计算金额`);
      }
      if (!isBlank(before.overtime_manual_amount)) {
        parts.push(`取消加班费调整 ${money(before.overtime_manual_amount)}，恢复为计算加班费`);
      }
    } else {
      parts.push(`取消调整金额 ${money(before.manual_amount)}，恢复为计算金额`);
    }
  }
  const operationDetailChanged = before.calculated_amount !== after.calculated_amount
    || before.unit_price !== after.unit_price
    || before.discount_rate !== after.discount_rate
    || readCount(before) !== readCount(after);
  if (operationDetailChanged) {
    parts.push(`重新计算：${calcDetailText(before)} → ${calcDetailText(after)}`);
  } else if (overtimeOrder && before.overtime_calculated !== after.overtime_calculated) {
    parts.push(`加班费 ${money(before.overtime_calculated)} → ${money(after.overtime_calculated)}`);
  }
  if (hasAnimalFees(before) || hasAnimalFees(after)) {
    if (feeAmountDiffers(before, after, 'shipping_fee')) {
      parts.push(`运费 ${money(before.shipping_fee)} → ${money(after.shipping_fee)}`);
    } else if (feeKeptAsAdjustment(before, after, 'shipping_fee', 'shipping_adjusted')) {
      parts.push(`运费保持 ${money(after.shipping_fee)}，按调价保留`);
    }
    if (feeAmountDiffers(before, after, 'packaging_fee')) {
      parts.push(`包装费 ${money(before.packaging_fee)} → ${money(after.packaging_fee)}`);
    } else if (feeKeptAsAdjustment(before, after, 'packaging_fee', 'packaging_adjusted')) {
      parts.push(`包装费保持 ${money(after.packaging_fee)}，按调价保留`);
    }
  }
  parts.push(`订单金额 ${money(before.amount)} → ${money(after.amount)}`);
  const beforePayable = payableAmount(before);
  const afterPayable = payableAmount(after);
  if (beforePayable !== null || afterPayable !== null) {
    parts.push(`应付合计 ${money(beforePayable)} → ${money(afterPayable)}`);
  }
  // 实验代操作的说明由时间线单独展示，避免和正文里的「调价说明」重复
  if (reasonChange && !overtimeOrder) {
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
