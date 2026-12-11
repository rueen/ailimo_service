/**
 * 用户折扣变更日志模型
 *
 * 订单上只保存折扣快照，能证明"这一单按几折收的"，但无法回答
 * "这个 85 折是谁在什么时候给的"。本表用于记录折扣调整动作本身。
 *
 * 只增不改：仅在下单折扣被修改时写入。
 */
const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const UserDiscountLog = sequelize.define('UserDiscountLog', {
    id: {
      type: DataTypes.INTEGER.UNSIGNED,
      primaryKey: true,
      autoIncrement: true,
      comment: '日志ID'
    },
    user_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      comment: '用户ID'
    },
    business: {
      type: DataTypes.STRING(20),
      allowNull: false,
      comment: '业务类型：equipment-设备预约 experiment-实验代操作 animal-动物订购'
    },
    before_rate: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: true,
      comment: '变更前折扣（%），NULL 表示此前无记录'
    },
    after_rate: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: false,
      comment: '变更后折扣（%）'
    },
    operator_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      comment: '操作管理员ID'
    },
    operator_name: {
      type: DataTypes.STRING(50),
      allowNull: true,
      comment: '操作管理员名称（快照）'
    }
  }, {
    tableName: 'user_discount_logs',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: false,
    indexes: [
      { fields: ['user_id'] },
      { fields: ['business'] },
      { fields: ['created_at'] }
    ],
    comment: '用户折扣变更日志表'
  });

  return UserDiscountLog;
};
