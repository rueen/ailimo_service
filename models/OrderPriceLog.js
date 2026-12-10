/**
 * 订单价格日志模型（调价审计）
 * 只增不改：仅在下单/改价时写入，不提供修改、删除
 */
const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const OrderPriceLog = sequelize.define('OrderPriceLog', {
    id: {
      type: DataTypes.INTEGER.UNSIGNED,
      primaryKey: true,
      autoIncrement: true,
      comment: '日志ID'
    },
    order_type: {
      type: DataTypes.STRING(20),
      allowNull: false,
      comment: '业务类型：equipment-设备预约 experiment-实验代操作 animal-动物订购'
    },
    order_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      comment: '订单ID'
    },
    order_sn: {
      type: DataTypes.STRING(20),
      comment: '订单号（冗余，便于检索）'
    },
    action: {
      type: DataTypes.STRING(20),
      allowNull: false,
      comment: '操作类型：create-下单定价 adjust-手动调价 clear_adjust-取消调价 recalculate-重新计算 update_reason-修改调价说明'
    },
    before_amount: {
      type: DataTypes.DECIMAL(10, 2),
      comment: '变更前订单金额'
    },
    after_amount: {
      type: DataTypes.DECIMAL(10, 2),
      comment: '变更后订单金额'
    },
    before_snapshot: {
      type: DataTypes.JSON,
      comment: '变更前价格快照'
    },
    after_snapshot: {
      type: DataTypes.JSON,
      allowNull: false,
      comment: '变更后价格快照'
    },
    description: {
      type: DataTypes.STRING(500),
      comment: '变更说明（系统生成）'
    },
    reason: {
      type: DataTypes.STRING(200),
      comment: '调价原因（管理员填写的调价说明）'
    },
    operator_type: {
      type: DataTypes.TINYINT,
      allowNull: false,
      comment: '操作人类型：0-用户 1-管理员'
    },
    operator_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      comment: '操作人ID'
    },
    operator_name: {
      type: DataTypes.STRING(50),
      comment: '操作人名称（快照）'
    }
  }, {
    tableName: 'order_price_logs',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: false,
    indexes: [
      { fields: ['order_type', 'order_id'] },
      { fields: ['order_sn'] },
      { fields: ['operator_type', 'operator_id'] },
      { fields: ['action'] },
      { fields: ['created_at'] }
    ],
    comment: '订单价格日志表（调价审计）'
  });

  return OrderPriceLog;
};
