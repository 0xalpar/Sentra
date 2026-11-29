use crate::{Vault, VaultError};
use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Mint, Token, TokenAccount, TransferChecked},
};

pub const VIOLATION_LIMIT: u64 = 5;
pub const ACTIVE: u8 = 0;
pub const PAUSED: u8 = 1;
pub const SUSPENDED: u8 = 2;
pub const REVOKED: u8 = 3;
pub const PENDING: u8 = 0;
pub const PAID: u8 = 1;
pub const REJECTED: u8 = 2;
pub const EXPIRED: u8 = 3;
pub const MAX_LIST: usize = 10;
pub const MAX_LISTS_TOTAL: usize = 16;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, InitSpace)]
pub struct Policy {
    pub daily_limit: u64,
    pub max_transfer: u64,
    pub total_limit: u64,
    #[max_len(20)]
    pub allowlist: Vec<Pubkey>,
    #[max_len(20)]
    pub denylist: Vec<Pubkey>,
}
impl Policy {
    pub fn validate(&self) -> Result<()> {
        require!(
            self.max_transfer > 0
                && self.max_transfer <= self.daily_limit
                && self.max_transfer <= self.total_limit,
            VaultError::InvalidPolicy
        );
        // Lists are capped so that register_agent, with compute-budget instructions added by a
        // wallet, still fits in one 1232-byte transaction (see frontend/tests/tx-size.test.cjs).
        require!(
            self.allowlist.len() <= MAX_LIST
                && self.denylist.len() <= MAX_LIST
                && self.allowlist.len() + self.denylist.len() <= MAX_LISTS_TOTAL,
            VaultError::InvalidPolicy
        );
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct VaultGuard {
    pub epoch: u64,
    pub frozen: bool,
}

#[account]
#[derive(InitSpace)]
pub struct AgentRegistration {
    pub vault: Pubkey,
    pub key: Pubkey,
    pub status: u8,
    pub bump: u8,
    pub epoch: u64,
    pub last_nonce: u64,
    pub day: i64,
    pub daily_spent: u64,
    pub total_spent: u64,
    pub violations: u64,
    pub policy: Policy,
}

#[account]
#[derive(InitSpace)]
pub struct PaymentRequest {
    pub agent: Pubkey,
    pub vault: Pubkey,
    pub recipient: Pubkey,
    #[max_len(64)]
    pub recipient_label: String,
    pub amount: u64,
    pub nonce: u64,
    pub expires_at: i64,
    pub epoch: u64,
    pub created_at: i64,
    pub resolved_at: i64,
    pub status: u8,
    pub reason: u8,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct SetAgentEmergency<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(has_one = owner)]
    pub vault: Account<'info, Vault>,
    #[account(init_if_needed, payer = owner, space = 8 + VaultGuard::INIT_SPACE,
        seeds = [b"guard", vault.key().as_ref()], bump)]
    pub guard: Account<'info, VaultGuard>,
    pub system_program: Program<'info, System>,
}

pub fn set_emergency(ctx: Context<SetAgentEmergency>, frozen: bool) -> Result<()> {
    let guard = &mut ctx.accounts.guard;
    if frozen && !guard.frozen {
        guard.epoch = guard.epoch.checked_add(1).ok_or(VaultError::Overflow)?;
    }
    guard.frozen = frozen;
    emit!(crate::VaultFreezeChanged {
        vault: ctx.accounts.vault.key(),
        owner: ctx.accounts.owner.key(),
        frozen
    });
    Ok(())
}

#[derive(Accounts)]
#[instruction(agent_key: Pubkey)]
pub struct RegisterAgent<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(has_one = owner)]
    pub vault: Account<'info, Vault>,
    #[account(init, payer = owner, space = 8 + AgentRegistration::INIT_SPACE,
        seeds = [b"agent", vault.key().as_ref(), agent_key.as_ref()], bump)]
    pub agent: Account<'info, AgentRegistration>,
    #[account(init_if_needed, payer = owner, space = 8 + VaultGuard::INIT_SPACE, seeds = [b"guard", vault.key().as_ref()], bump)]
    pub guard: Account<'info, VaultGuard>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ManageAgent<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = owner)]
    pub vault: Account<'info, Vault>,
    #[account(mut, has_one = vault, seeds = [b"agent", vault.key().as_ref(), agent.key.as_ref()], bump = agent.bump)]
    pub agent: Account<'info, AgentRegistration>,
    #[account(seeds = [b"guard", vault.key().as_ref()], bump)]
    pub guard: Account<'info, VaultGuard>,
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct SubmitPayment<'info> {
    #[account(mut)]
    pub agent_signer: Signer<'info>,
    pub vault: Account<'info, Vault>,
    #[account(mut, has_one = vault, constraint = agent.key == agent_signer.key() @ VaultError::WrongAgent,
        seeds = [b"agent", vault.key().as_ref(), agent_signer.key().as_ref()], bump = agent.bump)]
    pub agent: Account<'info, AgentRegistration>,
    #[account(init, payer = agent_signer, space = 8 + PaymentRequest::INIT_SPACE,
        seeds = [b"request", agent.key().as_ref(), &nonce.to_le_bytes()], bump)]
    pub request: Account<'info, PaymentRequest>,
    #[account(seeds = [b"guard", vault.key().as_ref()], bump)]
    pub guard: Account<'info, VaultGuard>,
    #[account(address = vault.mint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault)]
    pub vault_token: Account<'info, TokenAccount>,
    /// CHECK: Only the public key is used as the destination token-account authority.
    pub recipient: UncheckedAccount<'info>,
    #[account(init_if_needed, payer = agent_signer, associated_token::mint = mint, associated_token::authority = recipient)]
    pub recipient_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ResolvePayment<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = owner)]
    pub vault: Account<'info, Vault>,
    #[account(mut, has_one = vault, seeds = [b"agent", vault.key().as_ref(), agent.key.as_ref()], bump = agent.bump)]
    pub agent: Account<'info, AgentRegistration>,
    #[account(mut, has_one = vault, has_one = agent,
        seeds = [b"request", agent.key().as_ref(), &request.nonce.to_le_bytes()], bump = request.bump)]
    pub request: Account<'info, PaymentRequest>,
    #[account(seeds = [b"guard", vault.key().as_ref()], bump)]
    pub guard: Account<'info, VaultGuard>,
    #[account(address = vault.mint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault)]
    pub vault_token: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint, constraint = recipient_token.owner == request.recipient @ VaultError::WrongRecipient)]
    pub recipient_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

// Rejected authenticated requests return Ok so the receipt and suspension survive.
// Invalid signatures/accounts fail before this function and cannot penalize another agent.
fn decision(
    agent: &mut AgentRegistration,
    amount: u64,
    recipient: Pubkey,
    expires: i64,
    now: i64,
    balance: u64,
    approved: bool,
) -> (u8, u8) {
    if expires <= now {
        return (EXPIRED, 1);
    }
    if agent.status != ACTIVE {
        return (REJECTED, 2);
    }
    let day = (now + 10_800).div_euclid(86_400); // Europe/Istanbul UTC+03, calendar-day boundary.
    if agent.day != day {
        agent.day = day;
        agent.daily_spent = 0;
    }
    let p = &agent.policy;
    let violation = if amount == 0 {
        4
    } else if p.denylist.contains(&recipient) {
        5
    } else if amount > p.max_transfer {
        6
    } else if amount > p.daily_limit.saturating_sub(agent.daily_spent) {
        7
    } else if amount > p.total_limit.saturating_sub(agent.total_spent) {
        8
    } else {
        0
    };
    if violation != 0 {
        agent.violations = agent.violations.saturating_add(1);
        if agent.violations >= VIOLATION_LIMIT {
            agent.status = SUSPENDED;
        }
        return (REJECTED, violation);
    }
    if amount > balance {
        return (REJECTED, 9);
    }
    if !approved && !p.allowlist.contains(&recipient) {
        return (PENDING, 10);
    }
    (PAID, 0)
}

fn pay<'info>(
    vault: &Account<'info, Vault>,
    from: &Account<'info, TokenAccount>,
    to: &Account<'info, TokenAccount>,
    mint: &Account<'info, Mint>,
    program: &Program<'info, Token>,
    amount: u64,
) -> Result<()> {
    let id = vault.vault_id.to_le_bytes();
    let bump = [vault.bump];
    let seeds: &[&[u8]] = &[b"vault", vault.owner.as_ref(), &id, &bump];
    token::transfer_checked(
        CpiContext::new_with_signer(
            program.to_account_info(),
            TransferChecked {
                from: from.to_account_info(),
                to: to.to_account_info(),
                mint: mint.to_account_info(),
                authority: vault.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        mint.decimals,
    )
}

pub fn register(ctx: Context<RegisterAgent>, agent_key: Pubkey, policy: Policy) -> Result<()> {
    policy.validate()?;
    require!(!ctx.accounts.guard.frozen, VaultError::FrozenVault);
    require!(agent_key != Pubkey::default(), VaultError::WrongAgent);
    let a = &mut ctx.accounts.agent;
    a.vault = ctx.accounts.vault.key();
    a.key = agent_key;
    a.bump = ctx.bumps.agent;
    a.status = ACTIVE;
    a.epoch = ctx.accounts.guard.epoch;
    a.policy = policy;
    a.day = (Clock::get()?.unix_timestamp + 10_800).div_euclid(86_400);
    emit!(AgentChanged {
        agent: a.key(),
        vault: a.vault,
        status: a.status
    });
    Ok(())
}
pub fn update_policy(ctx: Context<ManageAgent>, policy: Policy) -> Result<()> {
    policy.validate()?;
    require!(ctx.accounts.agent.status != REVOKED, VaultError::Revoked);
    ctx.accounts.agent.policy = policy;
    emit!(AgentChanged {
        agent: ctx.accounts.agent.key(),
        vault: ctx.accounts.vault.key(),
        status: ctx.accounts.agent.status
    });
    Ok(())
}
/// Owner status changes. Pure so the rules can be unit tested: revoked is terminal, a suspended
/// agent can only be resumed or revoked, resuming needs the emergency stop to be off, joins the
/// current emergency epoch and resets only the violation counter.
fn transition(a: &mut AgentRegistration, status: u8, guard: &VaultGuard) -> Result<()> {
    require!(
        [ACTIVE, PAUSED, REVOKED].contains(&status),
        VaultError::InvalidStatus
    );
    require!(a.status != REVOKED, VaultError::Revoked);
    require!(
        a.status != SUSPENDED || status != PAUSED,
        VaultError::InvalidStatus
    );
    if status == ACTIVE {
        require!(!guard.frozen, VaultError::FrozenVault);
        if a.status == SUSPENDED {
            a.violations = 0;
        }
        a.epoch = guard.epoch;
    }
    a.status = status;
    Ok(())
}
pub fn set_status(ctx: Context<ManageAgent>, status: u8) -> Result<()> {
    let guard = &ctx.accounts.guard;
    let a = &mut ctx.accounts.agent;
    transition(a, status, guard)?;
    emit!(AgentChanged {
        agent: a.key(),
        vault: a.vault,
        status
    });
    Ok(())
}
/// Request checks that run before a receipt is written. A failure aborts the transaction, so
/// it can never touch the violation counter.
fn check_request(
    label: &str,
    nonce: u64,
    last_nonce: u64,
    expires_at: i64,
    now: i64,
) -> Result<()> {
    require!(
        !label.trim().is_empty() && label.len() <= 64,
        VaultError::InvalidRecipientLabel
    );
    require!(nonce > last_nonce, VaultError::Replay);
    require!(
        expires_at <= now.saturating_add(86_400),
        VaultError::InvalidExpiry
    );
    Ok(())
}
pub fn submit(
    ctx: Context<SubmitPayment>,
    nonce: u64,
    amount: u64,
    expires_at: i64,
    recipient_label: String,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &mut ctx.accounts.agent;
    require!(
        ctx.accounts.recipient.key() != ctx.accounts.vault.key(),
        VaultError::WrongRecipient
    );
    check_request(&recipient_label, nonce, a.last_nonce, expires_at, now)?;
    a.last_nonce = nonce;
    let r = &mut ctx.accounts.request;
    r.agent = a.key();
    r.vault = ctx.accounts.vault.key();
    r.recipient = ctx.accounts.recipient.key();
    r.recipient_label = recipient_label;
    r.amount = amount;
    r.nonce = nonce;
    r.expires_at = expires_at;
    r.epoch = ctx.accounts.guard.epoch;
    r.created_at = now;
    r.bump = ctx.bumps.request;
    let (status, reason) = if ctx.accounts.guard.frozen || a.epoch != r.epoch {
        (REJECTED, 3)
    } else {
        decision(
            a,
            amount,
            r.recipient,
            expires_at,
            now,
            ctx.accounts.vault_token.amount,
            false,
        )
    };
    r.status = status;
    r.reason = reason;
    r.resolved_at = if status == PENDING { 0 } else { now };
    if status == PAID {
        pay(
            &ctx.accounts.vault,
            &ctx.accounts.vault_token,
            &ctx.accounts.recipient_token,
            &ctx.accounts.mint,
            &ctx.accounts.token_program,
            amount,
        )?;
        a.daily_spent = a
            .daily_spent
            .checked_add(amount)
            .ok_or(VaultError::Overflow)?;
        a.total_spent = a
            .total_spent
            .checked_add(amount)
            .ok_or(VaultError::Overflow)?;
    }
    emit!(PaymentDecided {
        request: r.key(),
        agent: a.key(),
        status,
        reason
    });
    Ok(())
}
pub fn resolve(ctx: Context<ResolvePayment>, approved: bool) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let r = &mut ctx.accounts.request;
    let a = &mut ctx.accounts.agent;
    require!(r.status == PENDING, VaultError::AlreadyResolved);
    let (status, reason) = if approved
        && (ctx.accounts.guard.frozen || r.epoch != ctx.accounts.guard.epoch || a.epoch != r.epoch)
    {
        (REJECTED, 3)
    } else if approved {
        decision(
            a,
            r.amount,
            r.recipient,
            r.expires_at,
            now,
            ctx.accounts.vault_token.amount,
            true,
        )
    } else {
        (REJECTED, 11)
    };
    r.status = status;
    r.reason = reason;
    r.resolved_at = now;
    if status == PAID {
        pay(
            &ctx.accounts.vault,
            &ctx.accounts.vault_token,
            &ctx.accounts.recipient_token,
            &ctx.accounts.mint,
            &ctx.accounts.token_program,
            r.amount,
        )?;
        a.daily_spent = a
            .daily_spent
            .checked_add(r.amount)
            .ok_or(VaultError::Overflow)?;
        a.total_spent = a
            .total_spent
            .checked_add(r.amount)
            .ok_or(VaultError::Overflow)?;
    }
    emit!(PaymentDecided {
        request: r.key(),
        agent: a.key(),
        status,
        reason
    });
    Ok(())
}

#[event]
pub struct AgentChanged {
    pub agent: Pubkey,
    pub vault: Pubkey,
    pub status: u8,
}
#[event]
pub struct PaymentDecided {
    pub request: Pubkey,
    pub agent: Pubkey,
    pub status: u8,
    pub reason: u8,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policy_applies_at_istanbul_midnight_and_preserves_total_spend() {
        let recipient = Pubkey::new_unique();
        // 1970-01-02 00:00 in UTC+03.
        let midnight = 75_600;
        let mut agent = AgentRegistration {
            vault: Pubkey::new_unique(),
            key: Pubkey::new_unique(),
            status: ACTIVE,
            bump: 0,
            epoch: 0,
            last_nonce: 0,
            day: 0,
            daily_spent: 18,
            total_spent: 28,
            violations: 0,
            policy: Policy {
                daily_limit: 20,
                max_transfer: 10,
                total_limit: 35,
                allowlist: vec![recipient],
                denylist: vec![],
            },
        };
        let expires = midnight + 60;
        assert_eq!(
            decision(&mut agent, 3, recipient, expires, midnight - 1, 100, true),
            (REJECTED, 7)
        );
        assert_eq!(
            decision(&mut agent, 8, recipient, expires, midnight, 100, true),
            (REJECTED, 8)
        );
        assert_eq!(agent.day, 1);
        assert_eq!(agent.daily_spent, 0);
        assert_eq!(agent.total_spent, 28);
        assert_eq!(
            decision(&mut agent, 11, recipient, expires, midnight, 100, true),
            (REJECTED, 6)
        );
        assert_eq!(
            decision(&mut agent, 7, recipient, expires, midnight, 100, false),
            (PAID, 0)
        );
        assert_eq!(
            decision(&mut agent, 7, recipient, expires, expires, 100, true),
            (EXPIRED, 1)
        );
    }

    fn code(r: Result<()>) -> u32 {
        match r {
            Err(anchor_lang::error::Error::AnchorError(e)) => e.error_code_number,
            Err(_) => 1,
            Ok(()) => 0,
        }
    }
    fn want(e: VaultError) -> u32 {
        code(Err(e.into()))
    }
    fn policy(allowlist: Vec<Pubkey>, denylist: Vec<Pubkey>) -> Policy {
        Policy {
            daily_limit: 100,
            max_transfer: 50,
            total_limit: 1000,
            allowlist,
            denylist,
        }
    }
    fn agent(policy: Policy) -> AgentRegistration {
        AgentRegistration {
            vault: Pubkey::new_unique(),
            key: Pubkey::new_unique(),
            status: ACTIVE,
            bump: 0,
            epoch: 0,
            last_nonce: 0,
            day: 0,
            daily_spent: 0,
            total_spent: 0,
            violations: 0,
            policy,
        }
    }
    const NOW: i64 = 1_000_000;

    #[test]
    fn denylist_wins_over_allowlist_and_counts_a_violation() {
        let r = Pubkey::new_unique();
        let mut a = agent(policy(vec![r], vec![r]));
        assert_eq!(
            decision(&mut a, 10, r, NOW + 60, NOW, 1000, true),
            (REJECTED, 5)
        );
        assert_eq!(a.violations, 1);
    }

    #[test]
    fn zero_amount_is_a_violation() {
        let r = Pubkey::new_unique();
        let mut a = agent(policy(vec![r], vec![]));
        assert_eq!(
            decision(&mut a, 0, r, NOW + 60, NOW, 1000, false),
            (REJECTED, 4)
        );
        assert_eq!(a.violations, 1);
    }

    #[test]
    fn unlisted_recipient_waits_for_owner_and_approval_pays() {
        let listed = Pubkey::new_unique();
        let other = Pubkey::new_unique();
        let mut a = agent(policy(vec![listed], vec![]));
        assert_eq!(
            decision(&mut a, 10, listed, NOW + 60, NOW, 1000, false),
            (PAID, 0)
        );
        assert_eq!(
            decision(&mut a, 10, other, NOW + 60, NOW, 1000, false),
            (PENDING, 10)
        );
        assert_eq!(
            decision(&mut a, 10, other, NOW + 60, NOW, 1000, true),
            (PAID, 0)
        );
        let mut empty = agent(policy(vec![], vec![]));
        assert_eq!(
            decision(&mut empty, 10, other, NOW + 60, NOW, 1000, false),
            (PENDING, 10)
        );
        assert_eq!(a.violations + empty.violations, 0);
    }

    #[test]
    fn approval_does_not_lift_limits() {
        let r = Pubkey::new_unique();
        let mut a = agent(policy(vec![], vec![]));
        assert_eq!(
            decision(&mut a, 51, r, NOW + 60, NOW, 1000, true),
            (REJECTED, 6)
        );
        a.daily_spent = 90;
        a.day = (NOW + 10_800).div_euclid(86_400);
        assert_eq!(
            decision(&mut a, 20, r, NOW + 60, NOW, 1000, true),
            (REJECTED, 7)
        );
        a.daily_spent = 0;
        a.total_spent = 990;
        assert_eq!(
            decision(&mut a, 20, r, NOW + 60, NOW, 1000, true),
            (REJECTED, 8)
        );
    }

    #[test]
    fn insufficient_balance_is_not_a_violation() {
        let r = Pubkey::new_unique();
        let mut a = agent(policy(vec![r], vec![]));
        assert_eq!(
            decision(&mut a, 40, r, NOW + 60, NOW, 10, false),
            (REJECTED, 9)
        );
        assert_eq!(a.violations, 0);
    }

    #[test]
    fn fifth_violation_suspends_and_later_requests_do_not_count() {
        let r = Pubkey::new_unique();
        let mut a = agent(policy(vec![r], vec![]));
        for _ in 0..4 {
            assert_eq!(
                decision(&mut a, 60, r, NOW + 60, NOW, 1000, false),
                (REJECTED, 6)
            );
            assert_eq!(a.status, ACTIVE);
        }
        assert_eq!(
            decision(&mut a, 60, r, NOW + 60, NOW, 1000, false),
            (REJECTED, 6)
        );
        assert_eq!(a.status, SUSPENDED);
        assert_eq!(
            decision(&mut a, 60, r, NOW + 60, NOW, 1000, false),
            (REJECTED, 2)
        );
        assert_eq!(a.violations, 5);
    }

    #[test]
    fn resume_resets_only_the_violation_counter() {
        let mut a = agent(policy(vec![], vec![]));
        a.status = SUSPENDED;
        a.violations = 5;
        a.last_nonce = 7;
        a.daily_spent = 30;
        a.total_spent = 40;
        a.day = 11;
        let guard = VaultGuard {
            epoch: 3,
            frozen: false,
        };
        assert_eq!(code(transition(&mut a, ACTIVE, &guard)), 0);
        assert_eq!(
            (
                a.status,
                a.violations,
                a.last_nonce,
                a.daily_spent,
                a.total_spent,
                a.day,
                a.epoch
            ),
            (ACTIVE, 0, 7, 30, 40, 11, 3)
        );
    }

    #[test]
    fn status_rules() {
        let open = VaultGuard {
            epoch: 0,
            frozen: false,
        };
        let stopped = VaultGuard {
            epoch: 1,
            frozen: true,
        };
        let mut a = agent(policy(vec![], vec![]));
        a.status = SUSPENDED;
        assert_eq!(
            code(transition(&mut a, PAUSED, &open)),
            want(VaultError::InvalidStatus)
        );
        assert_eq!(
            code(transition(&mut a, ACTIVE, &stopped)),
            want(VaultError::FrozenVault)
        );
        assert_eq!(
            code(transition(&mut a, SUSPENDED, &open)),
            want(VaultError::InvalidStatus)
        );
        assert_eq!(code(transition(&mut a, REVOKED, &open)), 0);
        assert_eq!(
            code(transition(&mut a, ACTIVE, &open)),
            want(VaultError::Revoked)
        );
        assert_eq!(
            code(transition(&mut a, PAUSED, &open)),
            want(VaultError::Revoked)
        );
        assert_eq!(a.status, REVOKED);
    }

    #[test]
    fn request_checks() {
        assert_eq!(
            code(check_request("", 1, 0, NOW, NOW)),
            want(VaultError::InvalidRecipientLabel)
        );
        assert_eq!(
            code(check_request("   ", 1, 0, NOW, NOW)),
            want(VaultError::InvalidRecipientLabel)
        );
        let long = "ş".repeat(33);
        assert_eq!(
            code(check_request(&long, 1, 0, NOW, NOW)),
            want(VaultError::InvalidRecipientLabel)
        );
        let fits = "ş".repeat(32);
        assert_eq!(code(check_request(&fits, 1, 0, NOW, NOW)), 0);
        assert_eq!(
            code(check_request("ok", 5, 5, NOW, NOW)),
            want(VaultError::Replay)
        );
        assert_eq!(
            code(check_request("ok", 6, 5, NOW + 86_401, NOW)),
            want(VaultError::InvalidExpiry)
        );
        assert_eq!(code(check_request("ok", u64::MAX, 5, NOW + 86_400, NOW)), 0);
    }

    #[test]
    fn policy_sizes_and_limits() {
        let keys = |n: usize| (0..n).map(|_| Pubkey::new_unique()).collect::<Vec<_>>();
        assert_eq!(code(policy(keys(10), keys(6)).validate()), 0);
        assert_eq!(
            code(policy(keys(10), keys(7)).validate()),
            want(VaultError::InvalidPolicy)
        );
        assert_eq!(
            code(policy(keys(11), vec![]).validate()),
            want(VaultError::InvalidPolicy)
        );
        let mut p = policy(vec![], vec![]);
        p.max_transfer = 0;
        assert_eq!(code(p.validate()), want(VaultError::InvalidPolicy));
        let mut p = policy(vec![], vec![]);
        p.max_transfer = p.daily_limit + 1;
        assert_eq!(code(p.validate()), want(VaultError::InvalidPolicy));
    }
}
