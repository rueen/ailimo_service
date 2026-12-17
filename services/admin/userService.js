/**
 * 管理端用户管理服务
 */
const db = require('../../models');
const logger = require('../../config/logger');
const { Op } = require('sequelize');
const { validator } = require('../../utils');
const { parseDiscount } = require('../../utils/money');
const { NO_DISCOUNT } = require('../common/pricingService');

/**
 * 用户折扣字段（%），按业务分别设置
 * key 为数据库字段名，value.business 为折扣日志中使用的业务标识
 */
const DISCOUNT_FIELDS = {
  equipment_discount: { label: '设备预约折扣', business: 'equipment' },
  animal_discount: { label: '动物订购折扣', business: 'animal' },
  experiment_discount: { label: '实验代操作折扣', business: 'experiment' }
};

/**
 * 校验并规范化用户折扣字段（空值视为无折扣 100）
 * @param {Object} userData - 用户数据（会被原地修改）
 */
const normalizeDiscountFields = (userData) => {
  Object.entries(DISCOUNT_FIELDS).forEach(([field, config]) => {
    if (field in userData) {
      const rate = parseDiscount(userData[field], config.label);
      userData[field] = rate === null ? 100 : rate;
    }
  });
};

/**
 * 记录用户折扣变更（仅在实际发生变化时写入）
 *
 * 订单表保存的是折扣快照，只能证明"这一单按几折计费"，
 * 无法追溯折扣本身是谁在何时调整的。这里补上这个缺口。
 *
 * 必须与用户数据的写入处于同一事务，否则会出现
 * "用户已更新成功、但日志写入失败"的假失败（接口报错但数据已改）。
 *
 * @param {Object} beforeSnapshot - 变更前的折扣值（{ equipment_discount: 100, ... }）；新建用户时传 null
 * @param {Number} userId - 用户ID
 * @param {Object} userData - 已规范化的更新数据
 * @param {Number} [adminId] - 操作管理员ID
 * @param {Object} [transaction] - 事务（应与用户写入处于同一事务）
 * @returns {Promise<void>}
 */
const recordDiscountChanges = async (beforeSnapshot, userId, userData, adminId, transaction = null) => {
  const changes = [];
  Object.entries(DISCOUNT_FIELDS).forEach(([field, config]) => {
    if (!(field in userData)) return;

    if (beforeSnapshot === null) {
      // 新建用户：此前的值不存在，before_rate 记 NULL 以区分"无历史记录"。
      // 默认无折扣（100）不记录，避免每次建用户都产生一条无意义的日志；
      // 只有创建时直接给了特殊折扣才留痕。
      const created = Number(userData[field]);
      if (created !== NO_DISCOUNT) {
        changes.push({ business: config.business, before_rate: null, after_rate: created });
      }
      return;
    }

    const rawBefore = beforeSnapshot[field];
    const before = rawBefore === null || rawBefore === undefined ? null : Number(rawBefore);
    const after = Number(userData[field]);
    if (before !== after) {
      changes.push({ business: config.business, before_rate: before, after_rate: after });
    }
  });

  if (changes.length === 0) return;

  // 操作人名称快照：管理员被删除后日志仍可读
  let operatorName = null;
  if (adminId) {
    const admin = await db.Administrator.findByPk(adminId, {
      attributes: ['id', 'username'],
      transaction
    });
    operatorName = admin ? admin.username : null;
  }

  await db.UserDiscountLog.bulkCreate(changes.map(item => ({
    user_id: userId,
    business: item.business,
    before_rate: item.before_rate,
    after_rate: item.after_rate,
    operator_id: adminId || null,
    operator_name: operatorName
  })), { transaction });
};

/**
 * 获取用户列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getUserList = async (params) => {
  try {
    const { page = 1, pageSize = 10, name, phone, keyword, organization_id, department_id, research_group_id, audit_status, status } = params;
    
    const where = {};
    
    // keyword 优先：同时搜索 name 和 phone
    if (keyword) {
      where[Op.or] = [
        { name: { [Op.like]: `%${keyword}%` } },
        { phone: { [Op.like]: `%${keyword}%` } }
      ];
    } else {
      // 如果没有 keyword，使用单独的 name 和 phone 搜索
      if (name) where.name = { [Op.like]: `%${name}%` };
      if (phone) where.phone = { [Op.like]: `%${phone}%` };
    }
    
    if (organization_id) where.organization_id = organization_id;
    if (department_id) where.department_id = department_id;
    if (research_group_id) where.research_group_id = research_group_id;
    if (audit_status !== undefined) where.audit_status = audit_status;
    if (status !== undefined) where.status = status;

    const offset = (page - 1) * pageSize;
    
    const { count, rows } = await db.User.findAndCountAll({
      where,
      include: [
        { model: db.Organization, as: 'organization', attributes: ['id', 'name'] },
        { model: db.Department, as: 'department', attributes: ['id', 'name'] },
        { model: db.ResearchGroup, as: 'research_group', attributes: ['id', 'name'] },
        { model: db.Administrator, as: 'auditBy', attributes: ['id', 'username'], paranoid: false },
        { model: db.Region, as: 'province', attributes: ['id', 'name', 'code'] },
        { model: db.Region, as: 'city', attributes: ['id', 'name', 'code'] },
        { model: db.Region, as: 'district', attributes: ['id', 'name', 'code'] }
      ],
      offset,
      limit: parseInt(pageSize),
      order: [['created_at', 'DESC']]
    });

    // 转换 auditBy 为 audit_by
    const list = rows.map(user => {
      const userData = user.toJSON();
      if (userData.auditBy) {
        userData.audit_by = userData.auditBy;
        delete userData.auditBy;
      }
      return userData;
    });

    return {
      list,
      total: count,
      page: parseInt(page),
      pageSize: parseInt(pageSize)
    };
  } catch (err) {
    logger.error(`Get user list failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取用户详情
 * @param {Number} userId - 用户ID
 * @returns {Promise<Object>}
 */
const getUserDetail = async (userId) => {
  try {
    const user = await db.User.findByPk(userId, {
      include: [
        { model: db.Organization, as: 'organization', attributes: ['id', 'name'] },
        { model: db.Department, as: 'department', attributes: ['id', 'name'] },
        { model: db.ResearchGroup, as: 'research_group', attributes: ['id', 'name'] },
        { model: db.Administrator, as: 'auditBy', attributes: ['id', 'username'], paranoid: false },
        { model: db.Region, as: 'province', attributes: ['id', 'name', 'code'] },
        { model: db.Region, as: 'city', attributes: ['id', 'name', 'code'] },
        { model: db.Region, as: 'district', attributes: ['id', 'name', 'code'] }
      ]
    });

    if (!user) {
      throw new Error('用户不存在');
    }

    // 转换 auditBy 为 audit_by
    const userData = user.toJSON();
    if (userData.auditBy) {
      userData.audit_by = userData.auditBy;
      delete userData.auditBy;
    }
    return userData;
  } catch (err) {
    logger.error(`Get user detail failed: ${err.message}`);
    throw err;
  }
};

/**
 * 创建用户（管理端手动创建）
 * @param {Object} userData - 用户数据
 * @param {Number} adminId - 创建人ID
 * @returns {Promise<Object>}
 */
const createUser = async (userData, adminId) => {
  const transaction = await db.sequelize.transaction();
  
  try {
    normalizeDiscountFields(userData);

    // 检查手机号是否已存在
    const existingUser = await db.User.findOne({ where: { phone: userData.phone } });
    if (existingUser) {
      throw new Error('该手机号已被注册');
    }

    // 验证组织机构是否存在
    if (userData.organization_id) {
      const org = await db.Organization.findByPk(userData.organization_id);
      if (!org) {
        throw new Error('组织机构不存在');
      }
    }

    // 验证学院是否存在且属于所选组织机构
    if (userData.department_id) {
      const dept = await db.Department.findByPk(userData.department_id);
      if (!dept) {
        throw new Error('学院不存在');
      }
      if (userData.organization_id && dept.organization_id !== userData.organization_id) {
        throw new Error('学院不属于所选的组织机构');
      }
    }

    // 验证课题组是否存在且属于所选学院
    if (userData.research_group_id) {
      const group = await db.ResearchGroup.findByPk(userData.research_group_id);
      if (!group) {
        throw new Error('课题组不存在');
      }
      if (userData.department_id && group.department_id !== userData.department_id) {
        throw new Error('课题组不属于所选的学院');
      }
    }

    // 验证地区ID（可选）
    if (userData.province_id || userData.city_id || userData.district_id) {
      const regionValidation = await validator.validateRegionIdsOptional(
        userData.province_id,
        userData.city_id,
        userData.district_id
      );
      if (!regionValidation.valid) {
        throw new Error(regionValidation.message);
      }
    }

    // 生成用户编号
    const { generateUserNo } = require('../../utils/orderSn');
    const userNo = await generateUserNo(transaction);

    // 如果未传入审核状态，管理端创建的用户默认审核通过
    const auditStatus = userData.audit_status !== undefined ? userData.audit_status : 1;
    
    // 构建创建数据
    const createData = {
      ...userData,
      user_no: userNo,
      audit_status: auditStatus,
      status: userData.status !== undefined ? userData.status : 1
    };
    
    // 如果审核状态为1（审核通过），记录审核时间和审核人
    if (auditStatus === 1) {
      createData.audit_time = new Date();
      createData.audit_by = adminId;
    }

    const user = await db.User.create(createData, { transaction });

    // 创建时如果直接设置了非默认折扣，同样需要留痕（before_rate 记 NULL 表示此前无记录）
    await recordDiscountChanges(null, user.id, userData, adminId, transaction);

    await transaction.commit();
    logger.info(`User created by admin: userId=${user.id}, userNo=${userNo}, auditStatus=${auditStatus}, by=${adminId}`);
    return user;
  } catch (err) {
    await transaction.rollback();
    logger.error(`Create user failed: ${err.message}`);
    throw err;
  }
};

/**
 * 更新用户信息
 * @param {Number} userId - 用户ID
 * @param {Object} userData - 更新数据
 * @param {Number} [adminId] - 操作管理员ID（用于折扣变更留痕）
 * @returns {Promise<void>}
 */
const updateUser = async (userId, userData, adminId = null) => {
  // 用户数据与折扣日志必须同事务：否则日志写入失败时，
  // 用户数据已提交、接口却返回失败，重试后前后值相同导致永久丢失变更记录
  const transaction = await db.sequelize.transaction();

  try {
    // 加行锁：折扣日志记录的是"变更前后"的差值。
    // 若不锁行，两个管理员同时改同一用户折扣时会都读到同一个旧值
    // （如 85→86 和 85→87 各记一条），最终值只有 87，日志与事实不符。
    const user = await db.User.findByPk(userId, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!user) {
      throw new Error('用户不存在');
    }

    // 折扣只影响之后的新订单，已有订单保留下单时的折扣快照
    normalizeDiscountFields(userData);

    // 如果修改手机号，检查是否重复
    if (userData.phone && userData.phone !== user.phone) {
      const existingUser = await db.User.findOne({
        where: {
          phone: userData.phone,
          id: { [Op.ne]: userId }
        },
        transaction
      });
      if (existingUser) {
        throw new Error('该手机号已被其他用户使用');
      }
    }

    // 验证组织机构
    if (userData.organization_id) {
      const org = await db.Organization.findByPk(userData.organization_id, { transaction });
      if (!org) {
        throw new Error('组织机构不存在');
      }
    }

    // 验证学院是否存在且属于所选组织机构
    if (userData.department_id) {
      const dept = await db.Department.findByPk(userData.department_id, { transaction });
      if (!dept) {
        throw new Error('学院不存在');
      }
      // 如果同时提供了organization_id，验证学院是否属于该组织机构
      const orgId = userData.organization_id !== undefined ? userData.organization_id : user.organization_id;
      if (orgId && dept.organization_id !== orgId) {
        throw new Error('学院不属于所选的组织机构');
      }
    }

    // 验证课题组是否存在且属于所选学院
    if (userData.research_group_id) {
      const group = await db.ResearchGroup.findByPk(userData.research_group_id, { transaction });
      if (!group) {
        throw new Error('课题组不存在');
      }
      // 如果同时提供了department_id，验证课题组是否属于该学院
      const deptId = userData.department_id !== undefined ? userData.department_id : user.department_id;
      if (deptId && group.department_id !== deptId) {
        throw new Error('课题组不属于所选的学院');
      }
    }

    // 验证地区ID（如果提供了）
    if (userData.province_id !== undefined || userData.city_id !== undefined || userData.district_id !== undefined) {
      // 如果提供了任意一个地区字段，必须三个都提供
      if (!userData.province_id || !userData.city_id || !userData.district_id) {
        throw new Error('省市区必须同时提供或同时不提供');
      }

      // 验证地区ID的有效性和层级关系
      const regionValidation = await validator.validateRegionIds(
        userData.province_id,
        userData.city_id,
        userData.district_id
      );
      if (!regionValidation.valid) {
        throw new Error(regionValidation.message);
      }
    }

    // 折扣变更留痕：必须在 update 之前抓取变更前的值，
    // 因为 user.update() 会直接修改实例属性
    const discountSnapshot = {};
    Object.keys(DISCOUNT_FIELDS).forEach(field => {
      discountSnapshot[field] = user[field];
    });

    await user.update(userData, { transaction });

    // 只记录真正发生变化的业务折扣；与用户更新同事务
    await recordDiscountChanges(discountSnapshot, user.id, userData, adminId, transaction);

    await transaction.commit();
    logger.info(`User updated: userId=${userId}`);
  } catch (err) {
    await transaction.rollback();
    logger.error(`Update user failed: ${err.message}`);
    throw err;
  }
};

/**
 * 审核用户
 * @param {Number} userId - 用户ID
 * @param {Number} auditStatus - 审核状态：1-通过 2-拒绝
 * @param {String} rejectReason - 拒绝原因
 * @param {Number} adminId - 审核人ID
 * @returns {Promise<void>}
 */
const auditUser = async (userId, auditStatus, rejectReason, adminId) => {
  try {
    const user = await db.User.findByPk(userId);
    
    if (!user) {
      throw new Error('用户不存在');
    }

    if (user.audit_status !== 0) {
      throw new Error('该用户已审核，无法重复审核');
    }

    const updateData = {
      audit_status: auditStatus,
      audit_time: new Date(),
      audit_by: adminId
    };

    if (auditStatus === 2) {
      if (!rejectReason) {
        throw new Error('拒绝时必须填写拒绝原因');
      }
      updateData.reject_reason = rejectReason;
    }

    await user.update(updateData);
    
    logger.info(`User audited: userId=${userId}, status=${auditStatus}, by=${adminId}`);
  } catch (err) {
    logger.error(`Audit user failed: ${err.message}`);
    throw err;
  }
};

/**
 * 启用/禁用用户
 * @param {Number} userId - 用户ID
 * @param {Number} status - 状态：0-禁用 1-启用
 * @returns {Promise<void>}
 */
const toggleUserStatus = async (userId, status) => {
  try {
    const user = await db.User.findByPk(userId);
    
    if (!user) {
      throw new Error('用户不存在');
    }

    await user.update({ status });
    
    logger.info(`User status toggled: userId=${userId}, status=${status}`);
  } catch (err) {
    logger.error(`Toggle user status failed: ${err.message}`);
    throw err;
  }
};

/**
 * 删除用户
 * @param {Number} userId - 用户ID
 * @returns {Promise<void>}
 */
const deleteUser = async (userId) => {
  try {
    const user = await db.User.findByPk(userId);
    
    if (!user) {
      throw new Error('用户不存在');
    }

    // 检查是否有关联订单
    const hasOrders = await Promise.all([
      db.EquipmentReservation.count({ where: { user_id: userId } }),
      db.CageReservation.count({ where: { user_id: userId } }),
      db.ExperimentOperation.count({ where: { user_id: userId } }),
      db.AnimalOrder.count({ where: { user_id: userId } }),
      db.ReagentOrder.count({ where: { user_id: userId } })
    ]);

    if (hasOrders.some(count => count > 0)) {
      throw new Error('该用户存在关联订单，无法删除');
    }

    await user.destroy();
    
    logger.info(`User deleted: userId=${userId}`);
  } catch (err) {
    logger.error(`Delete user failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取组织机构列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getOrganizationList = async (params) => {
  try {
    const { page = 1, pageSize = 10, name } = params;
    
    const where = {};
    if (name) where.name = { [Op.like]: `%${name}%` };

    const offset = (page - 1) * pageSize;
    
    const { count, rows } = await db.Organization.findAndCountAll({
      where,
      offset,
      limit: parseInt(pageSize),
      order: [['created_at', 'DESC']]
    });

    return {
      list: rows,
      total: count,
      page: parseInt(page),
      pageSize: parseInt(pageSize)
    };
  } catch (err) {
    logger.error(`Get organization list failed: ${err.message}`);
    throw err;
  }
};

/**
 * 创建组织机构
 * @param {String} name - 组织名称
 * @returns {Promise<Object>}
 */
const createOrganization = async (name) => {
  try {
    const organization = await db.Organization.create({ name });
    logger.info(`Organization created: ${name}`);
    return organization;
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') {
      throw new Error('组织机构名称已存在');
    }
    logger.error(`Create organization failed: ${err.message}`);
    throw err;
  }
};

/**
 * 更新组织机构
 * @param {Number} id - 组织ID
 * @param {String} name - 组织名称
 * @returns {Promise<void>}
 */
const updateOrganization = async (id, name) => {
  try {
    const organization = await db.Organization.findByPk(id);
    if (!organization) {
      throw new Error('组织机构不存在');
    }
    await organization.update({ name });
    logger.info(`Organization updated: id=${id}`);
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') {
      throw new Error('组织机构名称已存在');
    }
    logger.error(`Update organization failed: ${err.message}`);
    throw err;
  }
};

/**
 * 删除组织机构
 * @param {Number} id - 组织ID
 * @returns {Promise<void>}
 */
const deleteOrganization = async (id) => {
  try {
    const organization = await db.Organization.findByPk(id);
    if (!organization) {
      throw new Error('组织机构不存在');
    }

    // 检查是否有关联用户、学院或课题组
    const userCount = await db.User.count({ where: { organization_id: id } });
    const deptCount = await db.Department.count({ where: { organization_id: id } });
    
    if (userCount > 0 || deptCount > 0) {
      throw new Error('该组织机构存在关联数据，无法删除');
    }

    await organization.destroy();
    logger.info(`Organization deleted: id=${id}`);
  } catch (err) {
    logger.error(`Delete organization failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取学院列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getDepartmentList = async (params) => {
  try {
    const { page = 1, pageSize = 10, name, organization_id } = params;
    
    const where = {};
    if (name) where.name = { [Op.like]: `%${name}%` };
    if (organization_id) where.organization_id = organization_id;

    const offset = (page - 1) * pageSize;
    
    const { count, rows } = await db.Department.findAndCountAll({
      where,
      include: [
        { model: db.Organization, as: 'organization', attributes: ['id', 'name'] }
      ],
      offset,
      limit: parseInt(pageSize),
      order: [['created_at', 'DESC']]
    });

    return {
      list: rows,
      total: count,
      page: parseInt(page),
      pageSize: parseInt(pageSize)
    };
  } catch (err) {
    logger.error(`Get department list failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取学院详情
 * @param {Number} id - 学院ID
 * @returns {Promise<Object>}
 */
const getDepartmentDetail = async (id) => {
  try {
    const department = await db.Department.findByPk(id, {
      include: [
        { model: db.Organization, as: 'organization', attributes: ['id', 'name'] }
      ]
    });
    
    if (!department) {
      throw new Error('学院不存在');
    }
    
    return department;
  } catch (err) {
    logger.error(`Get department detail failed: ${err.message}`);
    throw err;
  }
};

/**
 * 创建学院
 * @param {String} name - 学院名称
 * @param {Number} organizationId - 组织ID
 * @returns {Promise<Object>}
 */
const createDepartment = async (name, organizationId) => {
  try {
    // 验证组织机构是否存在
    const org = await db.Organization.findByPk(organizationId);
    if (!org) {
      throw new Error('组织机构不存在');
    }

    const department = await db.Department.create({ 
      name, 
      organization_id: organizationId 
    });
    logger.info(`Department created: ${name}, orgId=${organizationId}`);
    return department;
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') {
      throw new Error('该组织机构下已存在同名学院');
    }
    logger.error(`Create department failed: ${err.message}`);
    throw err;
  }
};

/**
 * 更新学院
 * @param {Number} id - 学院ID
 * @param {String} name - 学院名称
 * @param {Number} organizationId - 组织ID
 * @returns {Promise<void>}
 */
const updateDepartment = async (id, name, organizationId) => {
  try {
    const department = await db.Department.findByPk(id);
    if (!department) {
      throw new Error('学院不存在');
    }

    // 如果修改了组织机构，验证组织机构是否存在
    if (organizationId && organizationId !== department.organization_id) {
      const org = await db.Organization.findByPk(organizationId);
      if (!org) {
        throw new Error('组织机构不存在');
      }
    }

    await department.update({ name, organization_id: organizationId });
    logger.info(`Department updated: id=${id}`);
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') {
      throw new Error('该组织机构下已存在同名学院');
    }
    logger.error(`Update department failed: ${err.message}`);
    throw err;
  }
};

/**
 * 删除学院
 * @param {Number} id - 学院ID
 * @returns {Promise<void>}
 */
const deleteDepartment = async (id) => {
  try {
    const department = await db.Department.findByPk(id);
    if (!department) {
      throw new Error('学院不存在');
    }

    // 检查是否有关联用户或课题组
    const userCount = await db.User.count({ where: { department_id: id } });
    const groupCount = await db.ResearchGroup.count({ where: { department_id: id } });
    
    if (userCount > 0 || groupCount > 0) {
      throw new Error('该学院存在关联数据，无法删除');
    }

    await department.destroy();
    logger.info(`Department deleted: id=${id}`);
  } catch (err) {
    logger.error(`Delete department failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取学院选项列表
 * @param {Number} organizationId - 组织ID（可选）
 * @returns {Promise<Array>}
 */
const getDepartmentOptions = async (organizationId) => {
  try {
    const where = organizationId ? { organization_id: organizationId } : {};
    const departments = await db.Department.findAll({
      where,
      attributes: ['id', 'name', 'organization_id'],
      order: [['name', 'ASC']]
    });
    return departments;
  } catch (err) {
    logger.error(`Get department options failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取课题组列表
 * @param {Object} params - 查询参数
 * @returns {Promise<Object>}
 */
const getResearchGroupList = async (params) => {
  try {
    const { page = 1, pageSize = 10, name, department_id } = params;
    
    const where = {};
    if (name) where.name = { [Op.like]: `%${name}%` };
    if (department_id) where.department_id = department_id;

    const offset = (page - 1) * pageSize;
    
    const { count, rows } = await db.ResearchGroup.findAndCountAll({
      where,
      include: [
        { 
          model: db.Department, 
          as: 'department', 
          attributes: ['id', 'name', 'organization_id'],
          include: [
            { model: db.Organization, as: 'organization', attributes: ['id', 'name'] }
          ]
        }
      ],
      offset,
      limit: parseInt(pageSize),
      order: [['created_at', 'DESC']]
    });

    // 序列化数据，确保嵌套的 organization 信息被正确返回
    const list = rows.map(row => {
      const data = row.toJSON();
      // 将嵌套的 organization 提升到顶层
      if (data.department && data.department.organization) {
        data.organization = data.department.organization;
      }
      return data;
    });

    return {
      list,
      total: count,
      page: parseInt(page),
      pageSize: parseInt(pageSize)
    };
  } catch (err) {
    logger.error(`Get research group list failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取课题组详情
 * @param {Number} id - 课题组ID
 * @returns {Promise<Object>}
 */
const getResearchGroupDetail = async (id) => {
  try {
    const group = await db.ResearchGroup.findByPk(id, {
      include: [
        { 
          model: db.Department, 
          as: 'department', 
          attributes: ['id', 'name', 'organization_id'],
          include: [
            { model: db.Organization, as: 'organization', attributes: ['id', 'name'] }
          ]
        }
      ]
    });
    
    if (!group) {
      throw new Error('课题组不存在');
    }
    
    return group;
  } catch (err) {
    logger.error(`Get research group detail failed: ${err.message}`);
    throw err;
  }
};

/**
 * 创建课题组
 * @param {String} name - 课题组名称
 * @param {Number} departmentId - 学院ID
 * @param {String} remark - 备注
 * @returns {Promise<Object>}
 */
const createResearchGroup = async (name, departmentId, remark) => {
  try {
    // 验证学院是否存在
    const dept = await db.Department.findByPk(departmentId);
    if (!dept) {
      throw new Error('学院不存在');
    }

    const group = await db.ResearchGroup.create({ 
      name, 
      department_id: departmentId,
      remark
    });
    logger.info(`Research group created: ${name}, deptId=${departmentId}`);
    return group;
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') {
      throw new Error('该学院下已存在同名课题组');
    }
    logger.error(`Create research group failed: ${err.message}`);
    throw err;
  }
};

/**
 * 更新课题组
 * @param {Number} id - 课题组ID
 * @param {String} name - 课题组名称
 * @param {Number} departmentId - 学院ID
 * @param {String} remark - 备注
 * @returns {Promise<void>}
 */
const updateResearchGroup = async (id, name, departmentId, remark) => {
  try {
    const group = await db.ResearchGroup.findByPk(id);
    if (!group) {
      throw new Error('课题组不存在');
    }

    // 如果修改了学院，验证学院是否存在
    if (departmentId && departmentId !== group.department_id) {
      const dept = await db.Department.findByPk(departmentId);
      if (!dept) {
        throw new Error('学院不存在');
      }
    }

    await group.update({ name, department_id: departmentId, remark });
    logger.info(`Research group updated: id=${id}`);
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') {
      throw new Error('该学院下已存在同名课题组');
    }
    logger.error(`Update research group failed: ${err.message}`);
    throw err;
  }
};

/**
 * 删除课题组
 * @param {Number} id - 课题组ID
 * @returns {Promise<void>}
 */
const deleteResearchGroup = async (id) => {
  try {
    const group = await db.ResearchGroup.findByPk(id);
    if (!group) {
      throw new Error('课题组不存在');
    }

    // 检查是否有关联用户
    const userCount = await db.User.count({ where: { research_group_id: id } });
    if (userCount > 0) {
      throw new Error('该课题组存在关联用户，无法删除');
    }

    await group.destroy();
    logger.info(`Research group deleted: id=${id}`);
  } catch (err) {
    logger.error(`Delete research group failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取组织机构选项列表
 * @returns {Promise<Array>}
 */
const getOrganizationOptions = async () => {
  try {
    const organizations = await db.Organization.findAll({
      attributes: ['id', 'name'],
      order: [['name', 'ASC']]
    });
    return organizations;
  } catch (err) {
    logger.error(`Get organization options failed: ${err.message}`);
    throw err;
  }
};

/**
 * 获取课题组选项列表
 * @param {Number} departmentId - 学院ID（可选）
 * @returns {Promise<Array>}
 */
const getResearchGroupOptions = async (departmentId) => {
  try {
    const where = departmentId ? { department_id: departmentId } : {};
    const groups = await db.ResearchGroup.findAll({
      where,
      attributes: ['id', 'name', 'department_id'],
      order: [['name', 'ASC']]
    });
    return groups;
  } catch (err) {
    logger.error(`Get research group options failed: ${err.message}`);
    throw err;
  }
};

module.exports = {
  getUserList,
  getUserDetail,
  createUser,
  updateUser,
  auditUser,
  toggleUserStatus,
  deleteUser,
  getOrganizationList,
  createOrganization,
  updateOrganization,
  deleteOrganization,
  getDepartmentList,
  getDepartmentDetail,
  createDepartment,
  updateDepartment,
  deleteDepartment,
  getDepartmentOptions,
  getResearchGroupList,
  getResearchGroupDetail,
  createResearchGroup,
  updateResearchGroup,
  deleteResearchGroup,
  getOrganizationOptions,
  getResearchGroupOptions
};
