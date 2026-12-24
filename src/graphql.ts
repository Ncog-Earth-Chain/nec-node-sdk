import axios from 'axios';
import {
  hexToEther,
  hexToDecimalString
} from './utils';

export interface GraphqlParams {
  url: string;
  variables: {
    address: string;
    cursor?: string | null;
    count: number;
  };
}

/**
 * Universal GraphQL query function using Axios for account queries.
 * Handles normalization of balances, values, tx counts, and staker info.
 */
/**
 * Turns a GraphQL response into the `account` object, or throws.
 *
 * WHY THIS EXISTS. Both queries used to end `if (!account) return result;` -- handing the caller the
 * raw envelope, `{ data: { account: null }, errors: [...] }`, in the slot where they expect account
 * data. GraphQL reports errors with **HTTP 200**, so axios does not reject and the catch below never
 * runs. The envelope carries no `txList` and no `tokenSummaries`, so every consumer's
 * `account?.txList?.edges || []` and `tokens?.tokenSummaries ?? []` read a server-side failure as an
 * account with nothing in it.
 *
 * THIS IS NOT A NEW DIAGNOSIS. The comment above getAllTransactions' query already records the
 * incident, in these words: asking for one field the deployed schema had dropped "failed the ENTIRE
 * query. That took transaction history down with it in both wallets: getAllTransactions returned an
 * errors object, every caller saw no account, and the UI reported an account with no transactions
 * rather than a broken request." The cause was fixed; the shape that made it silent was left in.
 *
 * `account(address: Address!): Account!` is NON-NULLABLE in the deployed schema, so a null account is
 * only ever a resolver error, never "no such account" -- an address that has never been seen comes
 * back as a real Account with zeroed fields. There is therefore no legitimate caller of the old
 * behaviour to preserve.
 */
function accountOrThrow(result: any, what: string): any {
  const errors = result?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const messages = errors.map((e: any) => e?.message).filter(Boolean).join('; ');
    throw new Error(
      `${what} failed: the GraphQL endpoint answered HTTP 200 with ${errors.length} error` +
      `${errors.length === 1 ? '' : 's'}: ${messages || JSON.stringify(errors)}`,
    );
  }
  const account = result?.data?.account;
  if (!account) {
    throw new Error(
      `${what} failed: the GraphQL endpoint answered without an account object. ` +
      `account(address:) is non-nullable in the schema, so this is a server-side failure, not an ` +
      `account with no history. Body began: ${JSON.stringify(result).slice(0, 200)}`,
    );
  }
  return account;
}

export async function getAllTransactions(params: GraphqlParams): Promise<any> {
  if (!params.url || typeof params.url !== 'string') {
    throw new Error('"url" is a required string parameter.');
  }
  if (!params.variables || typeof params.variables !== 'object') {
    throw new Error('"variables" is a required object parameter.');
  }
  if (!params.variables.address || typeof params.variables.address !== 'string') {
    throw new Error('"variables.address" is a required string parameter.');
  }
  if (params.variables.cursor && typeof params.variables.cursor !== 'string') {
    throw new Error('"variables.cursor" must be a string.');
  }
  if (!params.variables.count || typeof params.variables.count !== 'number') {
    throw new Error('"variables.count" must be a number.');
  }

  const url = params.url;
  const variables = params.variables;
  const query = `
    query AccountByAddress(
      $address: Address!
      $cursor: Cursor
      $count: Int!
    ) {
      account(address: $address) {
        address
        contract {
          address
          deployedBy {
            hash
            contractAddress
          }
          name
          version
          compiler
          sourceCode
          abi
          validated
          supportContact
          timestamp
        }
        balance
        totalValue
        txCount
        txList(cursor: $cursor, count: $count) {
          pageInfo {
            first
            last
            hasNext
            hasPrevious
          }
          totalCount
          edges {
            cursor
            transaction {
              hash
              nonce
              index
              from
              to
              contractAddress
              value
              inputData
              gasUsed
              gas
              gasPrice
              blockHash
              blockNumber
              status
              block {
                number
                timestamp
              }
              tokenTransactions {
                hash
                blockNumber
                trxIndex
                tokenAddress
                tokenName
                tokenSymbol
                tokenType
                tokenId
                tokenDecimals
                type
                sender
                recipient
                amount
              }
            }
          }
        }
        staker {
          id
          createdTime
          isActive
        }
      }
    }
  `;
  // `account.delegations` is deliberately absent. Stake delegation is not offered on chain, so the
  // field was removed from the explorer API -- and because GraphQL validates the whole document
  // before executing any of it, asking for one missing field failed the ENTIRE query. That took
  // transaction history down with it in both wallets: getAllTransactions returned an errors object,
  // every caller saw no account, and the UI reported an account with no transactions rather than a
  // broken request. Do not re-add a field here without confirming the deployed schema serves it.
  try {
    const response = await axios.post(url, {
      query,
      variables
    }, {
      headers: { 'Content-Type': 'application/json' }
    });

    const account = accountOrThrow(response?.data, 'getAllTransactions');

    if (account.balance) account.balance = hexToEther(account.balance);
    if (account.totalValue) account.totalValue = hexToEther(account.totalValue);
    if (account.txCount) account.txCount = hexToDecimalString(account.txCount);
    if (account.txList) {
      if (account.txList.totalCount) account.txList.totalCount = hexToDecimalString(account.txList.totalCount);
      if (Array.isArray(account.txList.edges)) {
        account.txList.edges.forEach((edge: any) => {
          if (!edge?.transaction) return;
          if (edge.transaction.value) edge.transaction.value = hexToEther(edge.transaction.value);
          if (edge.transaction.gasUsed) edge.transaction.gasUsed = hexToDecimalString(edge.transaction.gasUsed);
          if (edge.transaction.gasPrice) edge.transaction.gasPrice = hexToEther(edge.transaction.gasPrice);
          if (edge.transaction.gas) edge.transaction.gas = hexToDecimalString(edge.transaction.gas);
          if (edge.transaction.nonce) edge.transaction.nonce = hexToDecimalString(edge.transaction.nonce);
          if (edge.transaction.index) edge.transaction.index = hexToDecimalString(edge.transaction.index);
          if (edge.transaction.blockNumber) edge.transaction.blockNumber = hexToDecimalString(edge.transaction.blockNumber);
          if (edge.transaction.status) edge.transaction.status = hexToDecimalString(edge.transaction.status);
          if (edge.transaction.block) {
            if (edge.transaction.block.number) edge.transaction.block.number = hexToDecimalString(edge.transaction.block.number);
            if (edge.transaction.block.timestamp) edge.transaction.block.timestamp = hexToDecimalString(edge.transaction.block.timestamp);
          }
          if (Array.isArray(edge.transaction.tokenTransactions)) {
            edge.transaction.tokenTransactions.forEach((tokenTransaction: any) => {
              if (tokenTransaction?.amount) tokenTransaction.amount = hexToEther(tokenTransaction.amount);
            });
          }
        });
      }
    }
    // Delegation normalization removed with the query field above: the API no longer serves it, so
    // this branch could only ever be dead code.
    if (account.staker) {
      if (account.staker.createdTime) account.staker.createdTime = hexToDecimalString(account.staker.createdTime);
      if (account.staker.totalCount) account.staker.totalCount = hexToDecimalString(account.staker.totalCount);
      if (account.staker.totalValue) account.staker.totalValue = hexToEther(account.staker.totalValue);
      if (account.staker.totalRewards) account.staker.totalRewards = hexToEther(account.staker.totalRewards);
      if (account.staker.totalStaked) account.staker.totalStaked = hexToEther(account.staker.totalStaked);
      if (account.staker.totalUnstaked) account.staker.totalUnstaked = hexToEther(account.staker.totalUnstaked);
    }
    return account;
  } catch (error: any) {
    console.error('GraphQL API call failed:', error.message);
    if (error.response) {
      console.error('Response data:', error.response.data);
    }
    throw error;
  }
}

/**
 * GraphQL query function for token summaries using Axios.
 * Normalizes token amounts using hexToEther.
 */

export interface TokenParams {
  url: string;
  variables: {
    address: string;
  };
}

export async function getAllTokens(params: TokenParams): Promise<any> {
  if (!params.url || typeof params.url !== 'string') {
    throw new Error('"url" is a required string parameter.');
  }
  if (!params.variables || typeof params.variables.address !== 'string') {
    throw new Error('"variables.address" is a required string parameter.');
  }
  const url = params.url;
  const variables = { address: params.variables.address };
  const query = `
    query ($address: Address!) {
      account(address: $address) {
        tokenSummaries {
          tokenAddress
          tokenName
          tokenSymbol
          tokenType
          tokenDecimals
          type
          amount
        }
      }
    }
  `;
  try {
    const response = await axios.post(url, {
      query,
      variables
    }, {
      headers: { 'Content-Type': 'application/json' }
    });
    const account = accountOrThrow(response?.data, 'getAllTokens');
    if (account.tokenSummaries) {
      account.tokenSummaries.forEach((tokenSummary: any) => {
        if (tokenSummary.amount) tokenSummary.amount = hexToEther(tokenSummary.amount);
      });
    }
    return account;
  } catch (error: any) {
    console.error('Token API call failed:', error.message);
    if (error.response) {
      console.error('Response data:', error.response.data);
    }
    throw error;
  }
} 