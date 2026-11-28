use anchor_lang::prelude::*;
pub mod firewall;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Mint, Token, TokenAccount, TransferChecked},
};
pub use firewall::*;

// Deployed on Solana Devnet (upgrade authority 3ecGiBakokqTS177ER7hnARaWaetTeCACxzvxBaruyU2).
declare_id!("2s4hxmZ21o4dcFS2Ly2WEQzqPgUb8n8RDTazY7PuHDz9");
// Circle Devnet mint: 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU
const USDC_DEVNET: Pubkey = Pubkey::new_from_array([
    59, 68, 44, 179, 145, 33, 87, 241, 58, 147, 61, 1, 52, 40, 45, 3, 43, 95, 254, 205, 1, 162,
    219, 241, 183, 121, 6, 8, 223, 0, 46, 167,
]);

#[program]
pub mod agentvault {
    use super::*;
    pub fn set_agent_emergency(ctx: Context<SetAgentEmergency>, frozen: bool) -> Result<()> {
        firewall::set_emergency(ctx, frozen)
    }
    pub fn register_agent(
        ctx: Context<RegisterAgent>,
        agent_key: Pubkey,
        policy: Policy,
    ) -> Result<()> {
        firewall::register(ctx, agent_key, policy)
    }
    pub fn update_agent_policy(ctx: Context<ManageAgent>, policy: Policy) -> Result<()> {
        firewall::update_policy(ctx, policy)
    }
    pub fn set_agent_status(ctx: Context<ManageAgent>, status: u8) -> Result<()> {
        firewall::set_status(ctx, status)
    }
    pub fn submit_payment(
        ctx: Context<SubmitPayment>,
        nonce: u64,
        amount: u64,
        expires_at: i64,
        recipient_label: String,
    ) -> Result<()> {
        firewall::submit(ctx, nonce, amount, expires_at, recipient_label)
    }
    pub fn resolve_payment(ctx: Context<ResolvePayment>, approved: bool) -> Result<()> {
        firewall::resolve(ctx, approved)
    }
    pub fn initialize_vault(ctx: Context<InitializeVault>, vault_id: u64) -> Result<()> {
        let v = &mut ctx.accounts.vault;
        v.owner = ctx.accounts.owner.key();
        v.mint = ctx.accounts.mint.key();
        v.vault_id = vault_id;
        v.bump = ctx.bumps.vault;
        v.frozen = false;
        emit!(VaultCreated {
            vault: v.key(),
            owner: v.owner,
            vault_id
        });
        Ok(())
    }
    pub fn deposit(ctx: Context<OwnerTransfer>, amount: u64) -> Result<()> {
        require!(amount > 0, VaultError::ZeroAmount);
        let a = &ctx.accounts;
        token::transfer_checked(
            CpiContext::new(
                a.token_program.to_account_info(),
                TransferChecked {
                    from: a.owner_token.to_account_info(),
                    mint: a.mint.to_account_info(),
                    to: a.vault_token.to_account_info(),
                    authority: a.owner.to_account_info(),
                },
            ),
            amount,
            6,
        )?;
        emit!(VaultMovement {
            vault: a.vault.key(),
            owner: a.owner.key(),
            amount,
            withdrawal: false
        });
        Ok(())
    }
    pub fn withdraw(ctx: Context<OwnerTransfer>, amount: u64) -> Result<()> {
        let a = &ctx.accounts;
        // The emergency stop applies only to agent payments. The owner can
        // always recover funds into their own associated token account.
        require!(amount > 0, VaultError::ZeroAmount);
        require!(
            amount <= a.vault_token.amount,
            VaultError::InsufficientBalance
        );
        let id_bytes = a.vault.vault_id.to_le_bytes();
        let bump = [a.vault.bump];
        let seeds: &[&[u8]] = &[b"vault", a.vault.owner.as_ref(), &id_bytes, &bump];
        let signers = [seeds];
        token::transfer_checked(
            CpiContext::new_with_signer(
                a.token_program.to_account_info(),
                TransferChecked {
                    from: a.vault_token.to_account_info(),
                    mint: a.mint.to_account_info(),
                    to: a.owner_token.to_account_info(),
                    authority: a.vault.to_account_info(),
                },
                &signers,
            ),
            amount,
            6,
        )?;
        emit!(VaultMovement {
            vault: a.vault.key(),
            owner: a.owner.key(),
            amount,
            withdrawal: true
        });
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub owner: Pubkey,
    pub mint: Pubkey,
    pub vault_id: u64,
    pub bump: u8,
    // Deprecated and always false. Kept only so the account layout does not change.
    // The single agent-payment stop is VaultGuard.frozen, set by set_agent_emergency.
    pub frozen: bool,
}

#[derive(Accounts)]
#[instruction(vault_id: u64)]
pub struct InitializeVault<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(address = USDC_DEVNET @ VaultError::WrongMint, constraint = mint.decimals == 6 @ VaultError::WrongMint)]
    pub mint: Account<'info, Mint>,
    #[account(init, payer = owner, space = 8 + Vault::INIT_SPACE,
        seeds = [b"vault", owner.key().as_ref(), &vault_id.to_le_bytes()], bump)]
    pub vault: Account<'info, Vault>,
    #[account(init_if_needed, payer = owner, associated_token::mint = mint, associated_token::authority = vault)]
    pub vault_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OwnerTransfer<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"vault", owner.key().as_ref(), &vault.vault_id.to_le_bytes()], bump = vault.bump,
        has_one = owner @ VaultError::Unauthorized, has_one = mint @ VaultError::WrongMint)]
    pub vault: Account<'info, Vault>,
    #[account(address = USDC_DEVNET @ VaultError::WrongMint, constraint = mint.decimals == 6 @ VaultError::WrongMint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault)]
    pub vault_token: Account<'info, TokenAccount>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = owner)]
    pub owner_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[event]
pub struct VaultCreated {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub vault_id: u64,
}
#[event]
pub struct VaultMovement {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
    pub withdrawal: bool,
}
#[event]
pub struct VaultFreezeChanged {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub frozen: bool,
}
#[error_code]
pub enum VaultError {
    #[msg("Only the vault owner is authorized.")]
    Unauthorized,
    #[msg("Only the configured Devnet USDC mint is supported.")]
    WrongMint,
    #[msg("Amount must be positive.")]
    ZeroAmount,
    #[msg("Deprecated: the vault-level stop was removed; use set_agent_emergency.")]
    Frozen,
    #[msg("Insufficient vault balance.")]
    InsufficientBalance,
    #[msg("Vault agent payments are frozen")]
    FrozenVault,
    #[msg("Invalid agent public key or signer")]
    WrongAgent,
    #[msg("Invalid policy or address-list size")]
    InvalidPolicy,
    #[msg("Agent authorization has been revoked")]
    Revoked,
    #[msg("Invalid status")]
    InvalidStatus,
    #[msg("Nonce must increase")]
    Replay,
    #[msg("Expiry cannot exceed 24 hours")]
    InvalidExpiry,
    #[msg("Request already resolved")]
    AlreadyResolved,
    #[msg("Wrong recipient token authority")]
    WrongRecipient,
    #[msg("Amount overflow")]
    Overflow,
    #[msg("Recipient label must have 1 to 64 UTF-8 bytes")]
    InvalidRecipientLabel,
}
