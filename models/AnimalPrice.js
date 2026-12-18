/**
 * 动物订购价格
 * 一行对应「品系 + 规格」。品系已归属品牌，因此不重复存品牌。
 * 默认一个单价，雌性、雄性和不限都使用它。
 * 打开按雌雄分别定价后，才使用雌性单价和雄性单价。
 */
const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const AnimalPrice = sequelize.define('AnimalPrice', {
    id: {
      type: DataTypes.INTEGER.UNSIGNED,
      primaryKey: true,
      autoIncrement: true,
      comment: '价格ID'
    },
    variety_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      comment: '品系ID'
    },
    specification_id: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      comment: '规格ID'
    },
    price: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '统一单价（元/只）。未按雌雄分开时使用，NULL 表示询价'
    },
    split_by_gender: {
      type: DataTypes.TINYINT,
      allowNull: false,
      defaultValue: 0,
      comment: '是否按雌雄分别定价：0 否，1 是'
    },
    female_price: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '雌性单价（元/只）。仅按雌雄分开时使用，NULL 表示该性别未定价'
    },
    male_price: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '雄性单价（元/只）。仅按雌雄分开时使用，NULL 表示该性别未定价'
    },
    price_note: {
      type: DataTypes.STRING(200),
      allowNull: true,
      comment: '价格备注（如周龄加价说明，不参与自动计价）'
    },
    shipping_fee: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '运费（元/单）。NULL 表示跟随全局默认'
    },
    packaging_fee: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      comment: '包装费（元/单）。NULL 表示跟随全局默认'
    }
  }, {
    tableName: 'animal_prices',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { unique: true, fields: ['variety_id', 'specification_id'] },
      { fields: ['specification_id'] }
    ],
    comment: '动物订购价格表'
  });

  return AnimalPrice;
};
