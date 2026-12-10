/**
 * 设备预约价格功能
 * 日期: 2026-12-10
 *
 * 1. equipment 表新增 price（单价，元/时间段，NULL 表示未定价/询价）
 * 2. users 表新增 equipment_discount（设备预约折扣，百分比，100 表示无折扣）
 * 3. equipment_reservations 表新增价格快照字段
 *
 * 说明：历史订单价格字段保持 NULL，前端显示“-”，不计入金额统计
 */

-- 1. equipment.price
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'equipment'
  AND COLUMN_NAME = 'price';

SET @sql = IF(@exist = 0,
  'ALTER TABLE equipment ADD COLUMN price DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''单价（元/时间段），NULL 表示未定价（询价）'' AFTER details',
  'SELECT ''Column price already exists in equipment'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. users.equipment_discount
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'users'
  AND COLUMN_NAME = 'equipment_discount';

SET @sql = IF(@exist = 0,
  'ALTER TABLE users ADD COLUMN equipment_discount DECIMAL(5,2) NOT NULL DEFAULT 100.00 COMMENT ''设备预约折扣（%），100 表示无折扣，85 表示八五折'' AFTER user_input_research_group_name',
  'SELECT ''Column equipment_discount already exists in users'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. equipment_reservations 价格快照字段
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'equipment_reservations'
  AND COLUMN_NAME = 'amount';

SET @sql = IF(@exist = 0,
  'ALTER TABLE equipment_reservations
     ADD COLUMN unit_price DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''单价快照（元/时间段），NULL 表示下单时设备未定价'' AFTER time_slots,
     ADD COLUMN original_amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''原价 = 单价 × 时间段数'' AFTER unit_price,
     ADD COLUMN discount_rate DECIMAL(5,2) NOT NULL DEFAULT 100.00 COMMENT ''折扣快照（%），100 表示无折扣'' AFTER original_amount,
     ADD COLUMN calculated_amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''系统计算金额 = 原价 × 折扣'' AFTER discount_rate,
     ADD COLUMN manual_amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''管理员手动调整金额，NULL 表示未调整'' AFTER calculated_amount,
     ADD COLUMN amount DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''订单金额（最终），有手动调整金额时取手动金额，否则取系统计算金额'' AFTER manual_amount,
     ADD COLUMN price_remark VARCHAR(200) NULL DEFAULT NULL COMMENT ''调价说明（仅管理端可见）'' AFTER amount',
  'SELECT ''Price columns already exist in equipment_reservations'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
