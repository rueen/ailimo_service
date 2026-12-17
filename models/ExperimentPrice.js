/**
 * 实验代操作价格
 * 一行对应「操作内容 + 动物类型」。
 */
const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const ExperimentPrice = sequelize.define('ExperimentPrice', {
    id: {
      type: DataTypes.INTEGER.UNSIGNED,
      primaryKey: true,
      autoIncrement: true,
      comment: '价格ID'
    },
    operation_content_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      comment: '操作内容ID'
    },
    animal_type_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      comment: '动物类型ID'
    },
    price: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '单价（元），NULL 表示询价'
    },
    min_quantity: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      comment: '最低计费数量，NULL 表示不抬底'
    },
    unit_label: {
      type: DataTypes.STRING(20),
      allowNull: true,
      comment: '展示用单位，不参与计算'
    },
    price_note: {
      type: DataTypes.STRING(200),
      allowNull: true,
      comment: '价格备注，不参与自动计价'
    }
  }, {
    tableName: 'experiment_prices',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { unique: true, fields: ['operation_content_id', 'animal_type_id'] },
      { fields: ['animal_type_id'] }
    ],
    comment: '实验代操作价格表'
  });

  return ExperimentPrice;
};
