/**
 * 节假日例外
 * 只保存和自然周不同的日期。周六、周日默认休息，周一至周五默认上班，不入库。
 */
const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const Holiday = sequelize.define('Holiday', {
    id: {
      type: DataTypes.INTEGER.UNSIGNED,
      primaryKey: true,
      autoIncrement: true,
      comment: '节假日ID'
    },
    date: {
      type: DataTypes.DATEONLY,
      allowNull: false,
      unique: true,
      comment: '日期'
    },
    day_type: {
      type: DataTypes.TINYINT,
      allowNull: false,
      comment: '类型：0休息（按周末加班） 1上班（按工作日加班）'
    },
    remark: {
      type: DataTypes.STRING(100),
      allowNull: true,
      comment: '备注，如春节、国庆调休'
    }
  }, {
    tableName: 'holidays',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { unique: true, fields: ['date'] }
    ],
    comment: '节假日例外表'
  });

  return Holiday;
};
