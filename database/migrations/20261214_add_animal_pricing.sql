/**
 * 动物订购价格功能
 * 日期: 2026-12-14
 *
 * 1. animal_prices 价格目录（品系 + 规格；默认同一个单价，也可按雌雄分开）
 * 2. users.animal_discount 动物订购折扣
 * 3. animal_orders 价格快照字段
 *
 * 说明：历史订单金额字段保持 NULL，不回填
 */

-- 1. animal_prices
CREATE TABLE IF NOT EXISTS `animal_prices` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '价格ID',
  `variety_id` INT UNSIGNED NOT NULL COMMENT '品系ID',
  `specification_id` INT UNSIGNED NOT NULL COMMENT '规格ID',
  `price` DECIMAL(10,2) NULL DEFAULT NULL COMMENT '统一单价（元/只）。未按雌雄分开时，雌性、雄性和不限都使用该价格；NULL 表示询价',
  `split_by_gender` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否按雌雄分别定价：0 否，1 是',
  `female_price` DECIMAL(10,2) NULL DEFAULT NULL COMMENT '雌性单价（元/只）。仅 split_by_gender=1 时使用，NULL 表示该性别未定价',
  `male_price` DECIMAL(10,2) NULL DEFAULT NULL COMMENT '雄性单价（元/只）。仅 split_by_gender=1 时使用，NULL 表示该性别未定价',
  `price_note` VARCHAR(200) NULL DEFAULT NULL COMMENT '价格备注（如周龄加价说明，不参与自动计价）',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_animal_price_variety_spec` (`variety_id`, `specification_id`),
  KEY `idx_animal_price_specification` (`specification_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='动物订购价格表';

-- 2. users.animal_discount
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'users'
  AND COLUMN_NAME = 'animal_discount';

SET @sql = IF(@exist = 0,
  'ALTER TABLE users ADD COLUMN animal_discount DECIMAL(5,2) NOT NULL DEFAULT 100.00 COMMENT ''动物订购折扣（%），100 表示无折扣，85 表示八五折'' AFTER equipment_discount',
  'SELECT ''Column animal_discount already exists in users'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. animal_orders 价格快照字段
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'animal_orders'
  AND COLUMN_NAME = 'amount';

SET @sql = IF(@exist = 0,
  'ALTER TABLE animal_orders
     ADD COLUMN unit_price DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''单价快照（元/只），NULL 表示下单时未定价'' AFTER quantity,
     ADD COLUMN original_amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''原价 = 单价 × 数量'' AFTER unit_price,
     ADD COLUMN discount_rate DECIMAL(5,2) NOT NULL DEFAULT 100.00 COMMENT ''折扣快照（%），100 表示无折扣'' AFTER original_amount,
     ADD COLUMN calculated_amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''系统计算金额 = 原价 × 折扣'' AFTER discount_rate,
     ADD COLUMN manual_amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''管理员手动调整金额，NULL 表示未调整'' AFTER calculated_amount,
     ADD COLUMN amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''订单金额（最终），有手动调整金额时取手动金额，否则取系统计算金额'' AFTER manual_amount,
     ADD COLUMN price_remark VARCHAR(200) NULL DEFAULT NULL COMMENT ''调价说明（仅管理端可见）'' AFTER amount',
  'SELECT ''Price columns already exist in animal_orders'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
